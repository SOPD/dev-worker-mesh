import { homedir } from 'node:os'
import { join } from 'node:path'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { WebTaskServer } from './lib/web-server.mjs'
import { imTriggerFromExecution } from './lib/source.mjs'
import { NodeService } from './lib/node-service.mjs'
import { createNodeTaskToolDefinitions } from './lib/node-tools.mjs'
import { createSecretStore } from './lib/credential-store.mjs'
import { TaskCenter, contentDisposition } from './lib/task-center.mjs'
import { NodeConfiguration } from './lib/node-configuration.mjs'
import { createDshModelAccess, composeWorkflowDraft } from './lib/dsh-models.mjs'
import { createDshWorkRunner } from './lib/dsh-work-runner.mjs'
import { createDshFitAssessor } from './lib/dsh-fit-assessor.mjs'
import { createDwmWorkspaceManager } from './lib/dwm-workspace.mjs'
import { formatGlossaryLines } from './lib/mesh-briefing.mjs'
import { NodeAuditLog } from './lib/audit.mjs'

export const name = 'dsh-dev-worker-mesh'
export const inject = ['tools']

const RPC_ENDPOINT = 'dsh-dev-worker-mesh'
const PANEL_ACTOR = { via: 'dsh-tab', principal: 'node-operator' }

function auditRpc(auditLog, action, params) {
  try { auditLog?.audit?.(PANEL_ACTOR, action, { params }) } catch {}
}

function textTool(name, description, properties, required, execute) {
  return {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const value = await execute(args && typeof args === 'object' ? args : {}, exec)
      return JSON.parse(JSON.stringify(value === undefined ? null : value))
    },
  }
}

function rpcOk(value) {
  return { ok: true, value }
}

function rpcFailure(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

function parseRpcEnvelope(message, endpoint) {
  if (!message || typeof message !== 'object') return undefined
  if (message.type !== 'client-request' || message.method !== endpoint) return undefined
  if (typeof message.rpcId !== 'string') return undefined
  const call = message.payload
  if (!call || typeof call !== 'object' || typeof call.method !== 'string' || !('payload' in call)) return undefined
  if (!call.payload || typeof call.payload !== 'object') return undefined
  return { rpcId: message.rpcId, method: call.method, payload: call.payload }
}

const NODE_TASK_SKILL = [
  '---',
  'name: dsh-dev-worker-mesh',
  'description: 节点任务：提交与查询节点任务、关联节点；任务可选目标节点与工作流精确名称，本机不能执行时向已关联节点广播邀请，结果默认回写发起节点。',
  '---',
  '',
  '# dsh-dev-worker-mesh',
  '',
  'dev-worker-mesh 是运行在 DSH 中的 AI 原生多节点任务协作插件，核心理念是“资源 + 执行器 = 完成任务”：节点在本地使用已配置资源与 DSH Agent 完成工作，源节点提交任务并接收结果；团队以互联节点为信任域。用户要求提交节点任务、查询任务状态或关联节点时使用。Skill 只说明用法，不授予任何权限。',
  '',
  '调度不要求独立的负载均衡模块：AI 可以依据可见的节点信息、任务历史与会话上下文选择目标；交付格式、长度等要求可由工作流任务与 AI 自检承担，硬门控不是内建前提。',
  '',
  '## 工具',
  '- `dev_worker_task_submit`：提交一个任务，只需 `title` 和 `description`，不要要求用户先选执行方式或工作流类型；需要收窄范围时再传 `targetNodeId`（目标节点 UUID）或 `workflowName`（已发布工作流的精确名称）。提交返回 taskId。',
  '- `dev_worker_task_status`：按任务 UUID 查看本节点任务的状态、结果摘要、产物文件、失败信息与页面地址；本节点接收的远端任务也可查询。任务是否成功以任务记录为准，不要替用户宣称已完成验证、打包或部署。',
  '- `dev_worker_peer_add`：用对方节点地址与互联口令发起关联。优先让用户在“节点配置 → 连接与访问 → 节点互联”中操作；口令只用于建立关联，不要复述口令。',
  '',
  '## 路由与结果',
  '- 源节点是任务的唯一提交入口、任务写者和结果接收者。结果摘要与结果文件默认写入源节点 `tasks/<任务ID>/output/`，不经过中间节点；不需要选择接收节点。',
  '- 无目标时本机优先：有 `workflowName` 且本机唯一可用就绑定本机同名已发布工作流直接执行；否则按节点工作模式判断。只有本机不能执行才向广播目标（当前全部关联节点减去传播过滤器已覆盖的节点；直接收件节点不被自身过滤，过滤器有误判可能）广播邀请；广播后源节点不再参与候选。',
  '- 有目标时只由目标节点接取，非目标绝不接受；目标不能执行则任务失败，不回退其他节点。目标可经多跳转发到达。多个远端候选仍按遴选时间唯一授予：窗口内接受先排队，到点自检优先、否则最早到达；窗口结束后第一个有效接受立即获授。',
  '- 执行一旦开始或获得执行资格后失败，任务就终止并汇报原因，不自动广播、不重试、不换工作流、不重选。只有执行前判断本机不能执行才可能转发邀请；源节点的适配推断失败（模型错误、超时或结果无法解析）时不广播，任务按失败处理。',
  '- 节点不会自动拆解任务。失败后可依据结构化错误码建议用户补充描述，或在会话中拆成多个独立任务；不要期待一次失败自动重试或改道。',
  '',
  '## 工作模式与工作流',
  '- `resource`（默认）：对无名称任务做一次轻量本机适配推断，只依据任务与本机环境、资源和已发布可用工作流；只有本机存在与任务目标明确匹配且可用的已发布工作流时才判本机执行，否则广播。此路径只记录匹配提示，不绑定工作流流程。',
  '- `workflow-auto`：只能从调用方获准且匹配的已发布工作流中选择并绑定；匹配不到就广播，不回退通用任务。',
  '- `workflow-strict`：源节点不本机执行无名称任务；目标为本机时直接失败，否则广播。',
  '- 工作流没有跨节点 ID，也没有全局工作流目录：任务只保存要求的名称，执行节点绑定自己本地同名已发布工作流的 ID 与修订；节点内未归档的已发布工作流名称唯一，不同节点可以同名。要让任务实际绑定工作流（含 flow），使用 `workflowName`、从工作流详情页发起，或使用 `workflow-auto`。',
  '- 工作流调用范围（公开/本机/仅工作流指定/节点指定，默认本机）决定哪些源节点可调用该工作流；调用方是任务源节点，显式指定名称不能绕过节点名单。',
  '- `workflowMatched` 与匹配工作流字段只用于提示、搜索与展示；本机执行还是广播由工作模式、任务目标与工作流名称决定。',
  '- 工作流最终节点可以要求 AI 在交付前编写并运行校验程序；交付格式、长度等要求通过工作流任务与 AI 自检承担，内核不内置强制交付门控。',
  '',
  '## 节点关联、发现与安全',
  '- 关联需用对方节点地址与互联口令手工建立，不会自动发现局域网设备，也不能按节点名称查找节点。成功后双方保存独立关联凭据、交换发现信息并在重启后尝试重连。发起自己的任务不受“允许转发/允许执行”开关限制；允许执行会影响本机是否执行，允许转发只限制转发别人的邀请。',
  '- 发现信息只包括节点基本信息（nodeId、名称、描述、地址、协议版本）与对当前调用方可见的已发布工作流摘要（名称、说明、修订、自检状态）；不包含工作流 ID、资源、权限、流程、调用范围名单、凭据或额外网络地址。节点可按精确 IP 或节点 ID 屏蔽入站节点协议请求；屏蔽不解除已有关联，也不影响本机主动访问对方。',
  '- 节点协议使用互联口令、关联凭据与任务临时凭据鉴权，但不提供传输加密，仅按可信局域网或 VPN 使用。节点协议版本为 5，关联节点需同一版本。任务与各类凭据遵循同一截止时间，过期后一律无效。',
  '- 轻量适配推断会向 DSH 的模型服务发送任务标题、描述与本机能力摘要（节点基本信息、环境信息含主机名、自检状态、资源、可见的已发布工作流摘要；不含凭据、口令或 IP 地址）；摘要不随邀请转发，也不写入任务快照。',
  '- 资源、权限、工作流、自检、调用范围与调度许可都是配置和检查提示：worker 以 danger-full-access 无人值守运行，没有强制动作白名单，任务工作区不是安全沙箱。策略开关与调用范围只对遵守协议的节点生效，不是对恶意节点的技术防御。调度许可只改变 worker 提示，不改变访问权限。',
  '- 节点配置中的 Git 仓库地址会随任务提供给执行节点。令牌、密码、Cookie 永远不要写进对话、Skill、报告或命令参数。',
  '- 跨平台打包、关键文档调研等是通过任务描述与节点环境实现的使用场景，不是内置功能。',
  '',
  '## 术语',
  ...formatGlossaryLines(),
].join('\n')

export async function apply(ctx, _config = {}) {
  const logger = ctx.logger ?? console
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const rootDir = join(dshHome, 'dsh-dev-worker-mesh')
  const secretStore = createSecretStore(() => ctx.get('credentials'))

  const nodeService = new NodeService({
    rootDir: join(rootDir, 'node'),
    defaultConfig: {
      enabled: true,
      host: '127.0.0.1',
      port: 8657,
      acceptWorkflows: ['probe', 'file-echo', 'work'],
    },
    logger, secretStore,
  })
  await nodeService.init()
  const modelAccess = createDshModelAccess(ctx)
  const nodeConfiguration = new NodeConfiguration({
    rootDir: nodeService.rootDir, nodeId: nodeService.nodeId, secretStore,
    modelCatalog: modelAccess.catalog, modelProbe: modelAccess.probe,
    workflowComposer: input => composeWorkflowDraft(ctx, modelAccess.resolve(nodeConfiguration.state.node.applied.model), input),
  })
  await nodeConfiguration.init()
  const appliedNodeConfig = nodeConfiguration.state.node.applied
  await nodeService.saveConfigPatch({ enabled: true, host: appliedNodeConfig.host, port: appliedNodeConfig.port })
  nodeService.workflowGate = input => nodeConfiguration.admit(input)
  nodeService.selfCheckProvider = () => nodeConfiguration.selfCheckCompleted()
  nodeService.policyProvider = () => nodeConfiguration.appliedPolicy()
  nodeService.workflowPlanProvider = input => nodeConfiguration.planWorkflowForCaller(input)
  nodeService.bindingValidator = plan => nodeConfiguration.revalidateWorkflowPlan(plan)
  nodeService.autoCandidateProvider = ({ callerNodeId } = {}) => nodeConfiguration.autoInferenceCandidates({ callerNodeId })
  nodeService.discoveryProvider = ({ callerNodeId }) => nodeConfiguration.discoveryFor(callerNodeId)
  nodeService.workResourcesProvider = () => (nodeConfiguration.state.node.applied.resources || [])
    .filter(resource => resource.kind === 'git')
    .map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, locator: resource.locator }))
  const dwmWorkspace = createDwmWorkspaceManager(ctx, { logger, dshHome })
  void dwmWorkspace.ensure().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 初始化 DWMWorkspace 失败：${error?.message || error}`))
  const localContextProvider = options => {
    const source = options && typeof options === 'object' ? options : {}
    return nodeConfiguration.localCapabilityContext({ callerNodeId: source.callerNodeId || source.sourceNodeId || null, autoOnly: true })
  }
  nodeService.fitAssessor = createDshFitAssessor(ctx, {
    logger,
    resolveModel: () => modelAccess.resolve(nodeConfiguration.state.node.applied.model),
    localContextProvider,
  })
  nodeService.workRunner = createDshWorkRunner(ctx, {
    logger,
    resolveModel: () => modelAccess.resolve(nodeConfiguration.state.node.applied.model),
    workspaceGroup: dwmWorkspace,
    localContextProvider,
  })
  const taskCenter = new TaskCenter({ nodeService, logger })
  const auditLog = new NodeAuditLog({ rootDir: nodeService.rootDir, logger })
  await auditLog.init()
  const webServer = new WebTaskServer({
    nodeService,
    logger,
    auditLog,
    nodeConfiguration,
    getPassphrase: () => nodeConfiguration.getAccessToken(),
    canBypassAccess: req => nodeConfiguration.isLocalRequestAllowed(req),
    requirePassphrase: true,
  })
  const publicBaseUrlOverride = String(process.env.DSH_DEV_WORKER_MESH_PUBLIC_URL || '').replace(/\/+$/, '')
  const publicBaseUrlFor = status => publicBaseUrlOverride || String(status?.urls?.[0] || status?.localUrl || '').replace(/\/+$/, '')
  nodeConfiguration.setListenerStatus(await webServer.sync())
  nodeConfiguration.onApplied = async config => {
    const previous = nodeService.config()
    await nodeService.saveConfigPatch({ enabled: true, host: config.host, port: config.port })
    let listener = await webServer.sync()
    if (!listener.running) {
      await nodeService.saveConfigPatch({ enabled: true, host: previous.host, port: previous.port })
      listener = await webServer.sync()
      nodeConfiguration.setListenerStatus(listener)
      throw new Error(listener.error || '节点监听未能启动，已尝试恢复原监听')
    }
    nodeConfiguration.setListenerStatus(listener)
    const nextPublicBaseUrl = publicBaseUrlFor(listener)
    if (nextPublicBaseUrl) await nodeService.setPublicBaseUrl(nextPublicBaseUrl)
  }
  const nodeStatus = await webServer.status()
  const publicBaseUrl = publicBaseUrlFor(nodeStatus)
  if (publicBaseUrl) await nodeService.setPublicBaseUrl(publicBaseUrl)
  if (nodeService.config().enabled) void nodeService.reconnectPeers().catch(() => {})
  void nodeConfiguration.checkNode().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 节点启动自检失败：${error?.message || error}`))

  ctx.inject(['skills'], scoped => {
    scoped.effect(() => {
      const dispose = scoped.skills.register({
        name: 'dsh-dev-worker-mesh',
        description: '节点任务：提交与查询节点任务、关联节点；任务可选目标节点与工作流精确名称，本机不能执行时向已关联节点广播邀请，结果默认回写发起节点。',
        content: NODE_TASK_SKILL,
        source: 'runtime',
      })
      return () => dispose?.()
    }, 'dsh-dev-worker-mesh.skill')
  })

  const registerTool = definition => ctx.effect(() => ctx.tools.register(definition), `dsh-dev-worker-mesh.tool.${definition.name}`)

  for (const definition of createNodeTaskToolDefinitions(nodeService, {
    triggerFromExec: exec => imTriggerFromExecution(ctx, exec),
  })) {
    registerTool(textTool(
      definition.name,
      definition.description,
      definition.parameters.properties,
      definition.parameters.required ?? [],
      definition.execute,
    ))
  }

  ctx.inject(['qqbotGateway'], scoped => {
    scoped.effect(() => scoped.qqbotGateway.registerInboundHandler(async message => {
      try {
        return await nodeService.handleInboundMessage(message)
      } catch (error) {
        return { claimed: true, reply: `dsh-dev-worker-mesh 处理失败：${error?.message ?? error}` }
      }
    }), 'dsh-dev-worker-mesh.qq-inbound')
  })

  ctx.inject(['connection'], scoped => {
    scoped.effect(() => {
      const stop = scoped.connection.fetch.register({
        path: `/api/${RPC_ENDPOINT}`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async request => {
          if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
          const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
          if (contentType !== 'application/json') return new Response('content type must be application/json', { status: 415 })
          let message
          try { message = await request.json() } catch { return new Response('body is not JSON', { status: 400 }) }
          const call = parseRpcEnvelope(message, RPC_ENDPOINT)
          if (!call) {
            return Response.json({
              type: 'server-response',
              rpcId: typeof message?.rpcId === 'string' ? message.rpcId : 'invalid-request',
              result: rpcFailure('bugfix/bad-request', '无效的请求信封'),
            })
          }
          let result
          try {
            const value = await dispatchRpc(call.method, call.payload, { webServer, nodeService, taskCenter, nodeConfiguration, auditLog })
            result = rpcOk(value)
          } catch (error) {
            result = rpcFailure(error?.code ?? 'bugfix/internal', error?.message ?? String(error))
          }
          return Response.json({ type: 'server-response', rpcId: call.rpcId, result })
        },
      })
      return () => { void Promise.resolve(stop).then(dispose => dispose?.()).catch(() => {}) }
    }, 'dsh-dev-worker-mesh.rpc')
    scoped.effect(() => {
      const stop = scoped.connection.fetch.register({
        path: `/api/${RPC_ENDPOINT}/file`,
        methods: ['GET'],
        fetch: async request => taskFileResponse(request, taskCenter),
      })
      return () => { void Promise.resolve(stop).then(dispose => dispose?.()).catch(() => {}) }
    }, 'dsh-dev-worker-mesh.file')
  })

  ctx.effect(() => () => {
    return Promise.all([
      auditLog.drain().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 等待审计写入失败：${error?.message || error}`)),
      webServer.stop().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 关闭任务中心失败：${error?.message || error}`)),
      nodeService.dispose().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 关闭节点服务失败：${error?.message || error}`)),
    ]).then(() => undefined)
  }, 'dsh-dev-worker-mesh.dispose')

  logger.info?.(`[dsh-dev-worker-mesh] 已加载，数据目录 ${rootDir}；节点 ${nodeService.nodeId}，监听 ${nodeService.config().host}:${nodeService.config().port}`)
}

export async function dispatchRpc(method, payload, { webServer, nodeService, taskCenter, nodeConfiguration, auditLog } = {}) {
  switch (method) {
    case 'node.task.submit': {
      const task = await nodeService.createTask(payload)
      auditRpc(auditLog, 'task.submit', { taskId: task?.taskId })
      return task
    }
    case 'nodeConfiguration.get':
      return nodeConfiguration.nodeView()
    case 'nodeConfiguration.check': {
      const check = await nodeConfiguration.checkNode({ config: payload?.config, confirmWriteActions: payload?.confirmWriteActions === true })
      auditRpc(auditLog, 'config.check', { ok: check?.ok === true, canStart: check?.canStart === true, confirmWriteActions: payload?.confirmWriteActions === true, candidate: payload?.config !== undefined && payload?.config !== null })
      return check
    }
    case 'nodeConfiguration.confirm': {
      const view = await nodeConfiguration.confirmConfig({ config: payload?.config, expectedRevision: payload?.expectedRevision })
      auditRpc(auditLog, 'config.confirm', { revision: view?.applied?.revision ?? null, expectedRevision: payload?.expectedRevision ?? null })
      return view
    }
    case 'nodeConfiguration.rotateToken':
      return nodeConfiguration.rotateAccessToken().then(result => {
        webServer.sessions.clear()
        auditRpc(auditLog, 'token.rotate', { rotated: true })
        return result
      })
    case 'nodeConfiguration.revealToken': {
      const token = await nodeConfiguration.getAccessToken()
      if (!token) throw Object.assign(new Error('尚未生成访问口令。'), { code: 'ACCESS_TOKEN_MISSING' })
      auditRpc(auditLog, 'token.reveal', { viewed: true })
      return { token }
    }
    case 'nodeLink.reveal': {
      const token = await nodeConfiguration.getLinkToken()
      if (!token) throw Object.assign(new Error('尚未生成节点互联口令。'), { code: 'LINK_TOKEN_MISSING' })
      auditRpc(auditLog, 'link.reveal', { viewed: true })
      return { token }
    }
    case 'nodeLink.rotate': {
      const result = await nodeConfiguration.rotateLinkToken()
      auditRpc(auditLog, 'link.rotate', { rotated: true })
      return result
    }
    case 'nodePeers.list':
      return { peers: await nodeService.peersView() }
    case 'nodePeers.add': {
      const peer = await nodeService.addPeer(payload.baseUrl, payload.linkToken)
      auditRpc(auditLog, 'peer.add', { nodeId: peer?.nodeId ?? null })
      return { peer }
    }
    case 'nodePeers.test': {
      const peer = await nodeService.testPeer(payload.nodeId)
      auditRpc(auditLog, 'peer.test', { nodeId: payload?.nodeId ?? null, status: peer?.status ?? null })
      return { peer }
    }
    case 'nodePeers.remove': {
      const result = await nodeService.removePeer(payload.nodeId)
      auditRpc(auditLog, 'peer.remove', { nodeId: payload?.nodeId ?? null })
      return result
    }
    case 'nodePeers.discover':
      return { peer: await nodeService.discoverPeer(payload.nodeId) }
    case 'nodeBlocks.list':
      return nodeService.listBlocks()
    case 'nodeBlocks.add': {
      const result = await nodeService.addBlock(payload)
      auditRpc(auditLog, 'block.add', { kind: payload?.kind ?? null, target: payload?.value ?? null })
      return result
    }
    case 'nodeBlocks.remove': {
      const result = await nodeService.removeBlock(payload)
      auditRpc(auditLog, 'block.remove', { kind: payload?.kind ?? null, target: payload?.value ?? null })
      return result
    }
    case 'nodeConfiguration.resourceSecret.set': {
      const result = await nodeConfiguration.setResourceSecret(payload.resourceId, payload.value)
      auditRpc(auditLog, 'resource.secret.set', { resourceId: payload?.resourceId ?? null })
      return result
    }
    case 'nodeConfiguration.resourceSecret.remove': {
      const result = await nodeConfiguration.removeResourceSecret(payload.resourceId)
      auditRpc(auditLog, 'resource.secret.remove', { resourceId: payload?.resourceId ?? null })
      return result
    }
    case 'nodeConfiguration.resource.check': {
      const result = await nodeConfiguration.checkResource(payload.resourceId, { confirmWriteActions: payload?.confirmWriteActions === true })
      auditRpc(auditLog, 'resource.check', { resourceId: payload?.resourceId ?? null, status: result?.status ?? null })
      return result
    }
    case 'workflows.list':
      return nodeConfiguration.workflowsView()
    case 'workflow.save': {
      const view = await nodeConfiguration.saveWorkflow(payload.workflow, { expectedRevision: payload.expectedRevision })
      auditRpc(auditLog, 'workflow.save', { workflowId: view?.id ?? null, revision: view?.draft?.revision ?? null })
      return view
    }
    case 'workflow.check': {
      const view = await nodeConfiguration.checkWorkflow(payload.id, { confirmWriteActions: payload?.confirmWriteActions === true })
      auditRpc(auditLog, 'workflow.check', { workflowId: payload?.id ?? null })
      return view
    }
    case 'workflow.publish': {
      const view = await nodeConfiguration.publishWorkflow(payload.id)
      auditRpc(auditLog, 'workflow.publish', { workflowId: view?.id ?? payload?.id ?? null, revision: view?.published?.revision ?? null })
      return view
    }
    case 'workflow.archive': {
      const view = await nodeConfiguration.archiveWorkflow(payload.id)
      auditRpc(auditLog, 'workflow.archive', { workflowId: payload?.id ?? null })
      return view
    }
    case 'workflow.compose': {
      const result = await nodeConfiguration.composeWorkflow(payload.description)
      auditRpc(auditLog, 'workflow.compose', { draftName: result?.draft?.name ?? null })
      return result
    }
    case 'tasks.list':
      return taskCenter.list(payload)
    case 'tasks.get':
      return { task: await taskCenter.get(payload.id) }
    default:
      throw Object.assign(new Error(`未知 RPC 方法：${method}`), { code: 'bugfix/unknown-method' })
  }
}

export async function taskFileResponse(request, taskCenter) {
  try {
    const url = new URL(request.url, 'http://localhost')
    const file = await taskCenter.resolveFile(url.searchParams.get('taskId') || '', url.searchParams.get('key') || '')
    const stream = Readable.toWeb(createReadStream(file.path))
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': file.mediaType,
        'Content-Length': String(file.size),
        'Content-Disposition': contentDisposition(file.name),
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    const status = error?.status === 404 ? 404 : 400
    return Response.json({ ok: false, error: { code: error?.code || 'TASK_FILE_ERROR', message: error?.message || String(error) } }, { status })
  }
}
