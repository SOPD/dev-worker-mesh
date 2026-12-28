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

export const name = 'dsh-dev-worker-mesh'
export const inject = ['tools']

const RPC_ENDPOINT = 'dsh-dev-worker-mesh'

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
  'description: 节点任务：提交与查询节点任务、关联节点。任务可选目标节点与工作流精确名称；未指定时源节点先做本机轻量适配推断，不能本机执行才向已关联节点广播邀请；任务结果默认提交到源节点该任务的任务文件夹。',
  '---',
  '',
  '# dsh-dev-worker-mesh',
  '',
  'dev-worker-mesh 是运行在 DSH 中的多节点任务插件。当用户要求提交节点任务、查询任务状态或关联节点时使用。Skill 只说明用法，不授予任何权限。',
  '',
  '## 产品口径',
  '- 提交任务只需标题和描述，可选 targetNodeId（目标节点 ID）与 workflowName（已发布工作流的精确名称）；源节点是唯一提交入口、任务写者和结果接收者。任务结果默认提交到源节点该任务的任务文件夹（output/）：结果摘要与结果文件直接提交，不经过中间节点。',
  '- 无目标时本机优先：指定工作流名称且本机唯一可用时，绑定本机同名已发布工作流直接本机执行；否则按节点工作模式判断（resource 按资源适配推断，workflow-auto 只能从获准且匹配的工作流中选择并绑定，workflow-strict 不本机执行无名称任务）。只有不能本机执行才向全部广播目标（当前全部关联节点减去路由历史）广播同一任务邀请，广播后源节点不再参与候选。',
  '- 有目标时只由目标节点接取，非目标绝不接受；目标不能执行则任务失败并汇报，不回退其他节点，目标可经多跳转发到达。多个远端候选仍按遴选时间唯一授予（自检优先、否则最早到达），同一任务同一时间只有一个获授节点；获授节点直连源节点接受、执行并提交结果。',
  '- 工作流没有跨节点 ID：任务只保存要求名称，执行节点绑定自己本地同名已发布工作流的 ID 与修订，没有全局工作流目录。节点关联后双方交换发现信息：可以看到对方节点名称、描述与对自己可见的已发布工作流摘要（名称、说明、修订、自检状态），看不到工作流 ID、资源、权限、调用范围名单或凭据。节点内未归档的已发布工作流名称唯一，不同节点可以同名；按名称请求的工作流任务可由持有同名已发布工作流且调用范围允许的关联节点执行。',
  '- 节点可配置工作模式、工作流调用范围（公开/本机/仅工作流指定/节点指定，调用方是任务源节点，默认本机）、允许转发（只限制转发别人的邀请）、允许执行（限制本节点全部本地工作）与调度许可（仅声明/自动推断/全局三档，默认自动推断）；发起自己的任务不受转发/执行开关限制。调度许可只是 worker 提示，不改变访问权限。',
  '- 本机适配推断失败（模型错误、超时或结果无法解析）时不广播，任务按失败处理。执行一旦开始或获得执行资格后失败即终止并汇报，不自动广播、不重试、不换工作流、不重选；只有执行前判断本机不适合才可能广播。',
  '- 任务的 workflowMatched 与 matchedWorkflow 标志用于提示与展示；本机执行还是广播由工作模式、任务目标与工作流名称决定。',
  '- 节点关联需要对方节点地址和互联口令，手工建立；之后保存关联、交换发现信息并尝试重连。不会自动发现局域网设备，只查看已直连节点；已关联节点通过节点关联互联构成去中心化的协作网络，任意节点都可发起任务。目标节点按节点 ID（UUID）填写，没有按名称查找节点的能力。节点可按精确 IP 或节点 ID 屏蔽对方发起的节点协议请求，屏蔽不解除已有关联，也不影响本机主动访问对方。',
  '- 节点协议使用互联口令、关联凭据和任务临时凭据鉴权，但不提供传输加密，仅按可信局域网或 VPN 使用；任务与各类凭据的过期遵循同一截止时间语义，过期后一律无效。节点协议版本为 4，关联节点需同一版本。',
  '- 资源、授权、工作流、自检、调用范围与调度许可都是配置和检查提示：worker 以 danger-full-access 无人值守运行，没有强制动作白名单，任务工作区不等于安全沙箱。策略开关与范围约束对遵守协议的节点生效，不是对恶意节点的技术防御。',
  '- 跨平台打包、关键文档调研等是通过任务描述和节点环境实现的使用场景，不是内置功能。',
  '',
  '## 术语',
  ...formatGlossaryLines(),
  '',
  '## 工具',
  '- `dev_worker_task_submit`：提交一个任务，只需提供 `title` 和 `description`，可选 `targetNodeId`（目标节点 ID）与 `workflowName`（已发布工作流的精确名称）。不要要求用户选择执行方式或工作流类型；未指定时源节点先做本机轻量适配推断，不能本机执行才自动向已关联节点广播邀请。',
  '- `dev_worker_task_status`：按任务 UUID 查看任务状态、结果、失败信息与页面地址；本节点接收的远端任务也可以查询。',
  '- `dev_worker_peer_add`：用对方节点地址和互联口令发起节点关联；关联成功后双方交换发现信息并可互相查看可见的已发布工作流摘要。优先在节点配置页完成，不要复述口令。',
  '',
  '## 边界',
  '- 源节点不会自动拆解任务；失败后根据结构化错误码建议用户补充描述或在会话中拆成多个独立任务。执行已开始后的失败只汇报原因，不会自动重新广播。',
  '- 节点配置中的 Git 仓库地址会随任务提供给执行节点。任务成功或失败以任务记录为准，不要假装已经完成验证、打包或部署。',
  '- 令牌、密码、Cookie 永远不要写进对话、Skill、报告或命令参数。',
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
  const webServer = new WebTaskServer({
    nodeService,
    logger,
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
        description: '节点任务：提交与查询节点任务、关联节点。源节点先做本机轻量适配推断，本机不适合或无匹配工作流时自动向已关联节点广播邀请；任务结果默认提交到源节点该任务的任务文件夹。',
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
            const value = await dispatchRpc(call.method, call.payload, { webServer, nodeService, taskCenter, nodeConfiguration })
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
      webServer.stop().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 关闭任务中心失败：${error?.message || error}`)),
      nodeService.dispose().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 关闭节点服务失败：${error?.message || error}`)),
    ]).then(() => undefined)
  }, 'dsh-dev-worker-mesh.dispose')

  logger.info?.(`[dsh-dev-worker-mesh] 已加载，数据目录 ${rootDir}；节点 ${nodeService.nodeId}，监听 ${nodeService.config().host}:${nodeService.config().port}`)
}

export async function dispatchRpc(method, payload, { webServer, nodeService, taskCenter, nodeConfiguration } = {}) {
  switch (method) {
    case 'node.task.submit':
      return nodeService.createTask(payload)
    case 'nodeConfiguration.get':
      return nodeConfiguration.nodeView()
    case 'nodeConfiguration.save':
      return nodeConfiguration.saveDesired(payload.config, { expectedRevision: payload.expectedRevision })
    case 'nodeConfiguration.check':
      return nodeConfiguration.checkNode({ confirmWriteActions: payload?.confirmWriteActions === true })
    case 'nodeConfiguration.apply':
      return nodeConfiguration.apply({ expectedRevision: payload.expectedRevision })
    case 'nodeConfiguration.rotateToken':
      return nodeConfiguration.rotateAccessToken().then(result => { webServer.sessions.clear(); return result })
    case 'nodeLink.reveal': {
      const token = await nodeConfiguration.getLinkToken()
      if (!token) throw Object.assign(new Error('尚未生成节点互联口令。'), { code: 'LINK_TOKEN_MISSING' })
      return { token }
    }
    case 'nodeLink.rotate':
      return nodeConfiguration.rotateLinkToken()
    case 'nodePeers.list':
      return { peers: await nodeService.peersView() }
    case 'nodePeers.add':
      return { peer: await nodeService.addPeer(payload.baseUrl, payload.linkToken) }
    case 'nodePeers.test':
      return { peer: await nodeService.testPeer(payload.nodeId) }
    case 'nodePeers.remove':
      return nodeService.removePeer(payload.nodeId)
    case 'nodePeers.discover':
      return { peer: await nodeService.discoverPeer(payload.nodeId) }
    case 'nodeBlocks.list':
      return nodeService.listBlocks()
    case 'nodeBlocks.add':
      return nodeService.addBlock(payload)
    case 'nodeBlocks.remove':
      return nodeService.removeBlock(payload)
    case 'nodeConfiguration.resourceSecret.set':
      return nodeConfiguration.setResourceSecret(payload.resourceId, payload.value)
    case 'nodeConfiguration.resourceSecret.remove':
      return nodeConfiguration.removeResourceSecret(payload.resourceId)
    case 'nodeConfiguration.resource.check':
      return nodeConfiguration.checkResource(payload.resourceId, { confirmWriteActions: payload?.confirmWriteActions === true })
    case 'workflows.list':
      return nodeConfiguration.workflowsView()
    case 'workflow.save':
      return nodeConfiguration.saveWorkflow(payload.workflow, { expectedRevision: payload.expectedRevision })
    case 'workflow.check':
      return nodeConfiguration.checkWorkflow(payload.id, { confirmWriteActions: payload?.confirmWriteActions === true })
    case 'workflow.publish':
      return nodeConfiguration.publishWorkflow(payload.id)
    case 'workflow.archive':
      return nodeConfiguration.archiveWorkflow(payload.id)
    case 'workflow.compose':
      return nodeConfiguration.composeWorkflow(payload.description)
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
