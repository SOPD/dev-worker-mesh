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
  'description: 节点任务：提交与查询节点任务、关联节点。源节点先做本机轻量适配推断，本机不适合或无匹配工作流时自动向已关联节点广播邀请；任务结果默认提交到源节点该任务的任务文件夹。',
  '---',
  '',
  '# dsh-dev-worker-mesh',
  '',
  'dev-worker-mesh 是运行在 DSH 中的多节点任务插件。当用户要求提交节点任务、查询任务状态或关联节点时使用。Skill 只说明用法，不授予任何权限。',
  '',
  '## 产品口径',
  '- 提交任务只需标题和描述；源节点是唯一提交入口、任务写者和结果接收者。任务结果默认提交到源节点该任务的任务文件夹（output/）：结果摘要与结果文件直接提交，不经过中间节点。',
  '- 提交后源节点先做本机轻量适配推断：不调用工具、不探索，只依据本机环境、已配置资源与已发布工作流判断任务能否在本机完成。',
  '- 本机适合且存在与任务目标匹配的已发布可用工作流时，任务在源节点隔离工作区执行；未找到匹配工作流或本机不适合时，源节点向全部广播目标（当前全部关联节点减去路由历史）固定广播同一任务邀请，仍由一个节点执行。',
  '- 多个候选接受时，源节点按遴选时间授予，同一任务同一时间只有一个获授节点；获授节点直连源节点接受、执行并提交结果。',
  '- 本机适配推断失败（模型错误、超时或结果无法解析）时不广播，任务按失败处理。',
  '- 节点关联需要对方节点地址和互联口令，手工建立；之后保存关联并尝试重连。不会自动发现设备；已关联节点通过节点关联互联构成去中心化的协作网络，任意节点都可发起任务。',
  '- 节点协议使用互联口令、关联凭据和任务临时凭据鉴权，但不提供传输加密，仅按可信局域网或 VPN 使用；任务与各类凭据的过期遵循同一截止时间语义，过期后一律无效。',
  '- 资源、授权、工作流与自检是配置和检查提示：worker 以 danger-full-access 无人值守运行，没有强制动作白名单，隔离工作区不等于安全沙箱。',
  '- 任务的 workflowMatched 与 matchedWorkflow 标志只是本机适配推断的提示与展示信息，不构成硬拦截，也不决定执行位置。',
  '- 跨平台打包、关键文档调研等是通过任务描述和节点环境实现的使用场景，不是内置功能；不支持按名称指定执行节点。',
  '',
  '## 术语',
  ...formatGlossaryLines(),
  '',
  '## 工具',
  '- `dev_worker_task_submit`：提交一个任务，只需提供 `title` 和 `description`。不要要求用户选择执行方式或工作流类型；提交后源节点先做本机轻量适配推断，本机不适合或无匹配工作流时自动向已关联节点广播邀请。',
  '- `dev_worker_task_status`：按任务 UUID 查看任务状态、结果、失败信息与页面地址；本节点接收的远端任务也可以查询。',
  '- `dev_worker_peer_add`：用对方节点地址和互联口令发起节点关联；优先在节点配置页完成，不要复述口令。',
  '',
  '## 边界',
  '- 源节点不会自动拆解任务；失败后根据结构化错误码建议用户补充描述或在会话中拆成多个独立任务。',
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
  nodeService.workResourcesProvider = () => (nodeConfiguration.state.node.applied.resources || [])
    .filter(resource => resource.kind === 'git')
    .map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, locator: resource.locator }))
  const dwmWorkspace = createDwmWorkspaceManager(ctx, { logger, dshHome })
  void dwmWorkspace.ensure().catch(error => logger.warn?.(`[dsh-dev-worker-mesh] 初始化 DWMWorkspace 失败：${error?.message || error}`))
  const localContextProvider = () => nodeConfiguration.localCapabilityContext()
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
