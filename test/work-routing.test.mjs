import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { TaskCenter } from '../lib/task-center.mjs'
import { createNodeTaskToolDefinitions } from '../lib/node-tools.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

function cannotHandle(message = '当前节点无法完成该任务') {
  return Object.assign(new Error(message), { code: 'WORK_CANNOT_HANDLE' })
}

async function startNode(t, name) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-work-routing-' + name + '-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: {
      enabled: true, host: '127.0.0.1', port: 0,
      selectionMs: 20, taskDeadlineMs: 15000,
      acceptWorkflows: ['probe', 'work'],
    },
    logger: { info() {}, warn() {} },
    secretStore: secrets,
  })
  await node.init()
  const router = new NodeRequestRouter({ nodeService: node, canAccessHuman: async () => true })
  const server = createServer((req, res) => {
    router.handle(req, res).then(handled => {
      if (!handled && !res.headersSent) { res.statusCode = 404; res.end('not found') }
    }).catch(error => {
      if (!res.headersSent) {
        const mapped = nodeRequestErrorResponse(error)
        res.statusCode = mapped.status
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: { code: mapped.code, message: mapped.message } }))
      } else res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  node.setPublicBaseUrl(base)
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }))
  return { node, base, temp, secrets, linkToken }
}

test('通用任务不再要求 mode 或 workflow：本机执行器直接完成', async t => {
  const a = await startNode(t, 'a')
  const calls = []
  a.node.workRunner = async work => {
    calls.push(work)
    return { summary: '本机检查完成', artifacts: [] }
  }
  const created = await a.node.createTask({ title: '检查风控代码', description: '检查风控仓库中的登录逻辑' })
  assert.equal(created.workflow, 'work')
  assert.equal(created.mode, 'local')
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded')
  assert.equal(task.result.summary, '本机检查完成')
  assert.equal(task.attempt, null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].title, '检查风控代码')
  assert.ok(calls[0].workspaceDir.endsWith(join(created.taskId, 'workspace')))
  assert.ok(calls[0].deliverablesDir.endsWith(join(created.taskId, 'workspace', 'deliverables')))
})

test('本机做不了时自动转发；接收节点任务中心可见并回传产物', async t => {
  const a = await startNode(t, 'source')
  const b = await startNode(t, 'linux')
  a.node.workResourcesProvider = () => [{ id: 'repo-1', name: '风控仓库', kind: 'git', locator: 'http://git.example/risk.git' }]
  b.node.workResourcesProvider = () => [{ id: 'repo-2', name: 'Linux 本地镜像', kind: 'git', locator: 'http://git.example/linux-mirror.git' }]
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false, reason: '源节点没有 Linux 打包环境' })
  let sourceCalls = 0
  a.node.workRunner = async () => { sourceCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  let received = null
  b.node.workRunner = async work => {
    received = work
    await mkdir(work.deliverablesDir, { recursive: true })
    const file = join(work.deliverablesDir, '风控客户端-linux.tar.gz')
    await writeFile(file, 'fake-linux-package-bytes')
    return { summary: 'Linux 客户端打包完成', artifacts: [{ path: file, name: '风控客户端-linux.tar.gz', mediaType: 'application/gzip' }] }
  }
  await a.node.addPeer(b.base, b.linkToken)

  const created = await a.node.createTask({ title: '打包 Linux 版风控客户端', description: '打包 Linux 版风控客户端并回传产物' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 10000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(task.mode, 'network')
  assert.equal(task.result.summary, 'Linux 客户端打包完成')
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.equal(sourceCalls, 0, '运行前判定转发后源节点不得再本机执行')
  assert.equal(received.title, '打包 Linux 版风控客户端')
  assert.deepEqual(received.resources.map(item => item.locator), ['http://git.example/risk.git', 'http://git.example/linux-mirror.git'])
  const artifact = task.files.find(file => file.role === 'output')
  assert.ok(artifact)
  assert.equal(artifact.name, '风控客户端-linux.tar.gz')
  const bytes = Buffer.from(await (await fetch(a.base + '/tasks/' + task.taskId + '/files/' + artifact.fileId)).arrayBuffer())
  assert.equal(bytes.toString(), 'fake-linux-package-bytes')

  const receivedView = (await b.node.listTasks()).find(item => item.taskId === task.taskId)
  assert.ok(receivedView, '接收节点任务列表必须包含收到的远端任务')
  assert.equal(receivedView.origin, 'remote')
  assert.equal(receivedView.title, '打包 Linux 版风控客户端')
  assert.equal(receivedView.status, 'succeeded')
  assert.equal(receivedView.selfChecked, false)
  assert.equal(receivedView.sourceNodeId, a.node.nodeId)
  assert.equal(receivedView.result.summary, 'Linux 客户端打包完成')
  assert.equal(receivedView.mode, 'remote')
  assert.equal(receivedView.files.length, 1)
  assert.equal(receivedView.files[0].name, '风控客户端-linux.tar.gz')
  assert.equal(receivedView.files[0].nodeDownloadUrl, undefined)
  const receivedBytes = Buffer.from(await (await fetch(b.base + '/tasks/' + task.taskId + '/files/' + receivedView.files[0].fileId)).arrayBuffer())
  assert.equal(receivedBytes.toString(), 'fake-linux-package-bytes')
  assert.equal(b.node.getTask(task.taskId).origin, 'remote')

  const center = new TaskCenter({ nodeService: b.node })
  const list = await center.list({})
  const card = list.tasks.find(item => item.id === task.taskId)
  assert.ok(card, '接收节点任务中心必须输出接收的远端任务')
  assert.equal(card.origin, 'remote')
  assert.equal(card.selfChecked, false)
  assert.equal(card.originLabel, '接收的远端任务')
  assert.equal(card.sourceLabel.includes('节点'), true)
  const detail = await center.get(task.taskId)
  assert.equal(detail.origin, 'remote')
  assert.equal(detail.selfChecked, false)
  assert.equal(detail.sourceNodeId, a.node.nodeId)
  assert.equal(detail.title, '打包 Linux 版风控客户端')
  assert.equal(detail.files.length, 1)
  assert.equal(detail.files[0].name, '风控客户端-linux.tar.gz')

  const restarted = new NodeService({ rootDir: b.node.rootDir, secretStore: b.secrets, logger: { info() {}, warn() {} } })
  await restarted.init()
  assert.ok((await restarted.listTasks()).some(item => item.taskId === task.taskId && item.origin === 'remote'))
})

test('执行节点自检完成时源任务、远端副本与任务中心均记录自检状态', async t => {
  const a = await startNode(t, 'selfcheck-a')
  const b = await startNode(t, 'selfcheck-b')
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  let sourceCalls = 0
  a.node.workRunner = async () => { sourceCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.workRunner = async () => ({ summary: '远端自检完成', artifacts: [] })
  b.node.selfCheckProvider = () => true
  await a.node.addPeer(b.base, b.linkToken)
  const created = await a.node.createTask({ title: '自检任务', description: '远端执行并记录自检状态' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 10000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(sourceCalls, 0)
  assert.equal(task.selfChecked, true)
  assert.equal(task.attempt.candidateSelfChecked, true)
  const receivedView = (await b.node.listTasks()).find(item => item.taskId === task.taskId)
  assert.equal(receivedView.selfChecked, true)
  const center = new TaskCenter({ nodeService: b.node })
  const card = (await center.list({})).tasks.find(item => item.id === task.taskId)
  assert.equal(card.selfChecked, true)
  const detail = await center.get(task.taskId)
  assert.equal(detail.selfChecked, true)
})

test('本机可以完成时不向节点广播，也不产生远端任务', async t => {
  const a = await startNode(t, 'local-ok')
  const b = await startNode(t, 'peer-idle')
  a.node.workRunner = async () => ({ summary: '源节点已经完成', artifacts: [] })
  let peerCalls = 0
  b.node.workRunner = async () => { peerCalls++; return { summary: '不应执行', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)
  const created = await a.node.createTask({ title: '检查风险前端', description: '检查前端页面问题' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded')
  assert.equal(task.result.summary, '源节点已经完成')
  assert.equal(peerCalls, 0)
  assert.equal((await b.node.listTasks()).some(item => item.taskId === task.taskId), false)
})

test('执行已开始后的失败只回报，不自动转发也不伪造成功', async t => {
  const a = await startNode(t, 'alone')
  a.node.workRunner = async () => { throw cannotHandle() }
  const created = await a.node.createTask({ title: '孤立打包', description: '打包 Linux 版客户端' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'WORK_CANNOT_HANDLE')
  assert.equal(task.mode, 'local')
  assert.equal(task.attempt, null)
  assert.equal(task.result, null)
})

test('通用任务工具不再把 mode 或工作流类型列为输入', async t => {
  const a = await startNode(t, 'tool')
  a.node.workRunner = async () => ({ summary: '工具提交完成', artifacts: [] })
  const tools = createNodeTaskToolDefinitions(a.node)
  const submit = tools.find(item => item.name === 'dev_worker_task_submit')
  assert.ok(submit)
  assert.equal(submit.parameters.properties.mode, undefined)
  assert.equal(submit.parameters.properties.workflowId, undefined)
  assert.equal(submit.parameters.properties.workflow, undefined)
  assert.equal(submit.parameters.required.includes('workflow'), false)
  const result = await submit.execute({ title: '检查组件', description: '检查风控仓库组件' }, {})
  assert.equal(result.ok, true)
  const task = await a.node.waitForTask(result.taskId)
  assert.equal(task.status, 'succeeded')
  assert.equal(task.result.summary, '工具提交完成')
})

test('flow 随任务 work 快照保存并原样转发给执行节点', async t => {
  const a = await startNode(t, 'flow-source')
  const b = await startNode(t, 'flow-exec')
  const flow = { name: '根节点', task: '根任务', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const received = []
  a.node.workflowGate = async () => ({ workflow: 'work', flow })
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  let sourceCalls = 0
  a.node.workRunner = async () => { sourceCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.workRunner = async work => { received.push(work); return { summary: '远端流程完成', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)
  const created = await a.node.createTask({ title: '流程任务', description: '按节点树执行', workflow: 'configured-workflow' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 20000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(sourceCalls, 0)
  assert.equal(task.mode, 'network')
  assert.equal(task.result?.summary, '远端流程完成', JSON.stringify(task.error))
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].flow, flow)
  const stored = JSON.parse(await readFile(join(a.node.tasksDir, created.taskId, 'task.json'), 'utf8'))
  assert.deepEqual(stored.work.flow, flow)
})

test('无 flow 的普通任务 work.flow 为 null 且任务快照不含 flow 字段', async t => {
  const a = await startNode(t, 'plain-flow')
  const calls = []
  a.node.workRunner = async work => { calls.push(work); return { summary: '完成', artifacts: [] } }
  const created = await a.node.createTask({ title: '普通任务', description: '没有节点树' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].flow, null)
  const stored = JSON.parse(await readFile(join(a.node.tasksDir, created.taskId, 'task.json'), 'utf8'))
  assert.equal('flow' in stored.work, false)
})

test('源节点适配推断 local 时记录匹配工作流并本机执行，不向已关联节点广播', async t => {
  const a = await startNode(t, 'fit-local-a')
  const b = await startNode(t, 'fit-local-b')
  const assessed = []
  const calls = []
  let peerCalls = 0
  a.node.fitAssessor = async input => {
    assessed.push(input)
    return { verdict: 'local', workflowMatched: true, matchedWorkflowId: 'wf-local', matchedWorkflowName: '本地检查流程', reason: '工作流与资源匹配' }
  }
  a.node.workRunner = async work => { calls.push(work); return { summary: '本机匹配后完成', artifacts: [] } }
  b.node.workRunner = async () => { peerCalls++; return { summary: '不应在远端执行', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)

  const created = await a.node.createTask({ title: '检查本地仓库', description: '按匹配的本地流程检查仓库' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded')
  assert.equal(task.mode, 'local')
  assert.equal(task.attempt, null)
  assert.equal(task.workflowMatched, true)
  assert.equal(task.matchedWorkflowId, 'wf-local')
  assert.equal(task.matchedWorkflowName, '本地检查流程')
  assert.equal(assessed.length, 1)
  assert.equal(assessed[0].title, '检查本地仓库')
  assert.equal(assessed[0].workflow, 'work')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].workflowMatched, true)
  assert.equal(calls[0].matchedWorkflowName, '本地检查流程')
  assert.equal(peerCalls, 0)
  assert.equal((await b.node.listTasks()).some(item => item.taskId === task.taskId), false)
})

test('源节点推断 forward 时广播，候选本机匹配后接单并回传工作流匹配标志', async t => {
  const a = await startNode(t, 'fit-forward-a')
  const b = await startNode(t, 'fit-forward-b')
  let sourceCalls = 0
  const assessments = []
  let remoteWork = null
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false, reason: '源节点没有匹配工作流' })
  a.node.workRunner = async () => { sourceCalls++; return { summary: '不应在源节点执行', artifacts: [] } }
  b.node.fitAssessor = async input => {
    assessments.push(input)
    return { verdict: 'local', workflowMatched: true, matchedWorkflowId: 'wf-remote', matchedWorkflowName: '远端构建流程', reason: '远端工作流与资源匹配' }
  }
  b.node.workRunner = async work => { remoteWork = work; return { summary: '远端匹配后完成', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)

  const created = await a.node.createTask({ title: '打包测试版本', description: '按本机匹配的已发布工作流打包' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.mode, 'network')
  assert.equal(task.workflowMatched, true)
  assert.equal(task.matchedWorkflowId, 'wf-remote')
  assert.equal(task.matchedWorkflowName, '远端构建流程')
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.equal(sourceCalls, 0)
  assert.equal(assessments.length, 1)
  assert.equal(assessments[0].title, '打包测试版本')
  assert.equal(remoteWork.description, '按本机匹配的已发布工作流打包')
  assert.equal(remoteWork.workflowMatched, true)
  assert.equal(remoteWork.matchedWorkflowName, '远端构建流程')
  const remote = (await b.node.listTasks()).find(item => item.taskId === task.taskId)
  assert.equal(remote.origin, 'remote')
  assert.equal(remote.workflowMatched, true)
  assert.equal(remote.matchedWorkflowId, 'wf-remote')
  assert.equal(remote.matchedWorkflowName, '远端构建流程')
})

test('源节点适配推断失败时不广播，任务明确失败', async t => {
  const a = await startNode(t, 'fit-error-a')
  const b = await startNode(t, 'fit-error-b')
  let peerAssessments = 0
  let peerCalls = 0
  a.node.fitAssessor = async () => { throw Object.assign(new Error('模型超时'), { code: 'FIT_ASSESSMENT_FAILED' }) }
  b.node.fitAssessor = async () => { peerAssessments++; return { verdict: 'local', workflowMatched: true } }
  b.node.workRunner = async () => { peerCalls++; return { summary: '不应执行', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)

  const created = await a.node.createTask({ title: '推断失败任务', description: '不应广播' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'FIT_ASSESSMENT_FAILED')
  assert.equal(peerAssessments, 0)
  assert.equal(peerCalls, 0)
  assert.equal((await b.node.listTasks()).some(item => item.taskId === task.taskId), false)
})

test('候选节点推断 forward 时不接单并按传播过滤器继续广播到更远节点', async t => {
  const a = await startNode(t, 'fit-chain-a')
  const b = await startNode(t, 'fit-chain-b')
  const c = await startNode(t, 'fit-chain-c')
  let bCalls = 0
  let cWork = null
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  b.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  c.node.fitAssessor = async () => ({ verdict: 'local', workflowMatched: true, matchedWorkflowId: 'wf-c', matchedWorkflowName: '末跳流程' })
  b.node.workRunner = async () => { bCalls++; return { summary: '中间节点不应执行', artifacts: [] } }
  c.node.workRunner = async work => { cWork = work; return { summary: '末跳节点完成', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(c.base, c.linkToken)

  const created = await a.node.createTask({ title: '跨两跳任务', description: '从中继节点继续按历史广播' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.result.summary, '末跳节点完成')
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  assert.equal(bCalls, 0)
  assert.ok(cWork)
  assert.equal(cWork.workflowMatched, true)
  assert.equal(cWork.matchedWorkflowName, '末跳流程')
  assert.equal((await b.node.listTasks()).some(item => item.taskId === task.taskId), false)
})

test('候选节点适配推断失败时不接单也不继续转发', async t => {
  const a = await startNode(t, 'fit-cand-error-a')
  const b = await startNode(t, 'fit-cand-error-b')
  const c = await startNode(t, 'fit-cand-error-c')
  let cAssessments = 0
  let cCalls = 0
  let bAssessments = 0
  let bCalls = 0
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  b.node.fitAssessor = async () => { bAssessments++; throw Object.assign(new Error('模型不可用'), { code: 'FIT_ASSESSMENT_FAILED' }) }
  b.node.workRunner = async () => { bCalls++; return { summary: '中间节点不应执行', artifacts: [] } }
  c.node.fitAssessor = async () => { cAssessments++; return { verdict: 'local', workflowMatched: true } }
  c.node.workRunner = async () => { cCalls++; return { summary: '不应执行', artifacts: [] } }
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(c.base, c.linkToken)

  const created = await a.node.createTask({ title: '候选推断失败', description: '不接单不转发', selectionMs: 20, taskDeadlineMs: 300 })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 2000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal(bAssessments, 1)
  assert.equal(bCalls, 0)
  assert.equal(cAssessments, 0)
  assert.equal(cCalls, 0)
  assert.equal((await c.node.listTasks()).some(item => item.taskId === task.taskId), false)
})
