import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { LINK_TOKEN_REF, NodeConfiguration } from '../lib/node-configuration.mjs'
import { createDshWorkRunner, FLOW_TOOL_NAME } from '../lib/dsh-work-runner.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

function policy(overrides = {}) {
  return { workMode: 'resource', allowForward: true, allowExecute: true, schedulingGuidance: 'inferred', ...overrides }
}

function stableUuid(text) {
  const hash = value => { let h = 2166136261; for (const ch of String(value)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
  const hex = value => value.toString(16).padStart(8, '0')
  const first = hash(text); const second = hash(text + ':second'); const third = hash(text + ':third')
  return hex(first) + '-' + hex(second).slice(0, 4) + '-4' + hex(third).slice(0, 3) + '-8' + hex(first).slice(0, 3) + '-' + hex(second) + hex(third).slice(0, 4)
}

function planFor(name, overrides = {}) {
  return {
    ok: true,
    plan: {
      workflowId: stableUuid(name),
      workflowName: name,
      revision: 2,
      resources: [{ id: 'r-' + name, name: '仓库' + name, kind: 'git', locator: 'http://git.example/' + name + '.git' }],
      resourcesComplete: true,
      flow: null,
      permissions: [],
      selfChecked: false,
      explicit: true,
      callerNodeId: '',
      ...overrides,
    },
  }
}

const notFound = { ok: false, code: 'WORKFLOW_NOT_FOUND', message: '本机没有已发布的同名工作流。' }

async function startNode(t, name, { selectionMs = 40, taskDeadlineMs = 6000, logger, defaultConfig = {} } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-task-targeting-' + name + '-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs, taskDeadlineMs, acceptWorkflows: ['probe', 'work'], ...defaultConfig },
    logger: logger || { info() {}, warn() {} },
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
  await node.setPublicBaseUrl(base)
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }))
  return { node, base, temp, secrets, linkToken }
}

async function connectAll(a, b) {
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
}

test('指定名称且本机唯一可用时直接本机执行：不调适配推断、不广播、记录 task 绑定', async t => {
  const a = await startNode(t, 'named-local')
  const b = await startNode(t, 'named-local-peer')
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  let fitCalls = 0
  a.node.fitAssessor = async () => { fitCalls++; return { verdict: 'local' } }
  const workCalls = []
  a.node.workRunner = async work => { workCalls.push(work); return { summary: '本机按名称完成', artifacts: [] } }
  b.node.workRunner = async () => { throw new Error('不应在远端执行') }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '按名称执行', description: '用指定工作流完成', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.mode, 'local')
  assert.equal(fitCalls, 0, '名称直接判定不得调用适配推断')
  assert.equal(workCalls.length, 1)
  assert.deepEqual(workCalls[0].resources, [{ id: 'r-报告流程', name: '仓库报告流程', kind: 'git', locator: 'http://git.example/报告流程.git' }])
  assert.deepEqual(task.selectedWorkflow, { nodeId: a.node.nodeId, workflowId: stableUuid('报告流程'), workflowName: '报告流程', revision: 2, selectedBy: 'task' })
  assert.equal(task.workflowMatched, true)
  assert.equal(task.matchedWorkflowId, stableUuid('报告流程'))
  assert.equal((await b.node.listTasks()).length, 0)
})

test('本机无同名工作流时广播，远端按名称接取并冻结本地资源执行', async t => {
  const a = await startNode(t, 'named-forward-a')
  const b = await startNode(t, 'named-forward-b')
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = () => notFound
  let sourceCalls = 0
  a.node.workRunner = async () => { sourceCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ callerNodeId, workflowName }) => workflowName === '报告流程' ? planFor('报告流程', { callerNodeId }) : notFound
  const remoteWork = []
  b.node.workRunner = async work => { remoteWork.push(work); return { summary: '远端按名称完成', artifacts: [] } }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '跨节点名称任务', description: '只有远端有这个名字', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.mode, 'network')
  assert.equal(sourceCalls, 0)
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.deepEqual(task.selectedWorkflow, { nodeId: b.node.nodeId, workflowId: stableUuid('报告流程'), workflowName: '报告流程', revision: 2, selectedBy: 'task' })
  assert.equal(remoteWork.length, 1)
  assert.deepEqual(remoteWork[0].resources, [{ id: 'r-报告流程', name: '仓库报告流程', kind: 'git', locator: 'http://git.example/报告流程.git' }], '执行节点必须使用本地绑定的工作流资源，而不是源节点通用资源')
  const remote = (await b.node.listTasks()).find(item => item.taskId === task.taskId)
  assert.equal(remote.origin, 'remote')
  assert.deepEqual(remote.selectedWorkflow, { nodeId: b.node.nodeId, workflowId: stableUuid('报告流程'), workflowName: '报告流程', revision: 2, selectedBy: 'task' })
})

test('远端工作流编号带 workflow- 前缀时按名称绑定仍被源节点接受', async t => {
  const a = await startNode(t, 'real-wfid-a')
  const b = await startNode(t, 'real-wfid-b')
  const workflowId = `workflow-${randomUUID()}`
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = () => notFound
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ callerNodeId, workflowName }) => workflowName === '真实编号流程' ? planFor('真实编号流程', { workflowId, callerNodeId }) : notFound
  b.node.workRunner = async () => ({ summary: '远端按真实编号完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '真实工作流编号', description: '远端本地编号带前缀', workflowName: '真实编号流程' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.deepEqual(task.selectedWorkflow, { nodeId: b.node.nodeId, workflowId, workflowName: '真实编号流程', revision: 2, selectedBy: 'task' })
})

test('节点内同名不唯一时不猜测：源节点不本机执行，转由网络处理', async t => {
  const a = await startNode(t, 'named-amb-a')
  const b = await startNode(t, 'named-amb-b')
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = () => ({ ok: false, code: 'WORKFLOW_NAME_AMBIGUOUS', message: '本机有多个已发布工作流同名。' })
  let sourceCalls = 0
  a.node.workRunner = async () => { sourceCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  b.node.workRunner = async () => ({ summary: '远端唯一同名完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '同名歧义', description: '源节点内重名', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(sourceCalls, 0)
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
})

test('有目标时非目标节点绝不执行，目标节点接取；目标不能接则最终失败不回退', async t => {
  const a = await startNode(t, 'target-a', { selectionMs: 30, taskDeadlineMs: 1200 })
  const b = await startNode(t, 'target-b', { selectionMs: 30, taskDeadlineMs: 1200 })
  const c = await startNode(t, 'target-c', { selectionMs: 30, taskDeadlineMs: 1200 })
  await a.node.addPeer(b.base, b.linkToken)
  await a.node.addPeer(c.base, c.linkToken)
  let aCalls = 0; let bCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.workRunner = async () => { bCalls++; return { summary: '非目标不应执行', artifacts: [] } }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  c.node.policyProvider = () => policy()
  c.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  c.node.workRunner = async () => ({ summary: '目标节点完成', artifacts: [] })
  const created = await a.node.createTask({ title: '定向任务', description: '只允许目标节点执行', targetNodeId: c.node.nodeId, workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  assert.equal(aCalls, 0, '有目标且非本机时源节点绝不本地执行')
  assert.equal(bCalls, 0, '非目标节点不得接受')
  const remoteC = (await c.node.listTasks()).find(item => item.taskId === task.taskId)
  assert.equal(remoteC.targetNodeId, c.node.nodeId)
})

test('目标节点禁止执行时诊断性拒绝，任务最终失败且不回退源节点', async t => {
  const warnings = []
  const a = await startNode(t, 'target-refuse-a', { selectionMs: 30, taskDeadlineMs: 700, logger: { info() {}, warn: message => warnings.push(String(message)) } })
  const b = await startNode(t, 'target-refuse-b', { selectionMs: 30, taskDeadlineMs: 700 })
  await connectAll(a, b)
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '源节点不应执行', artifacts: [] } }
  b.node.policyProvider = () => policy({ allowExecute: false })
  b.node.workRunner = async () => { throw new Error('目标禁止执行时不应调用') }
  const created = await a.node.createTask({ title: '定向被拒', description: '目标节点禁止执行', targetNodeId: b.node.nodeId })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal(aCalls, 0, '目标不能执行时不得回退源节点本机执行')
  assert.equal((await b.node.listTasks()).length, 0, '诊断性拒绝不得在拒绝节点写任务状态')
  assert.ok(warnings.some(message => message.includes('诊断性拒绝')), '源节点应记录诊断性拒绝日志')
})

test('目标为本机时只本机判定：可执行则执行，不可执行则失败且不广播', async t => {
  const a = await startNode(t, 'target-self-ok')
  const b = await startNode(t, 'target-self-peer')
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  a.node.workRunner = async () => ({ summary: '目标本机执行完成', artifacts: [] })
  b.node.workRunner = async () => { throw new Error('目标本机时不得广播') }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '定向本机', description: '目标是本机', targetNodeId: a.node.nodeId, workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.mode, 'local')
  assert.equal((await b.node.listTasks()).length, 0)

  const missing = await startNode(t, 'target-self-miss')
  missing.node.policyProvider = () => policy()
  missing.node.workflowPlanProvider = () => notFound
  missing.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  const created2 = await missing.node.createTask({ title: '定向本机缺名称', description: '本机没有该名称', targetNodeId: missing.node.nodeId, workflowName: '不存在流程' })
  const failed = await missing.node.waitForTask(created2.taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'WORKFLOW_NOT_FOUND')
  assert.equal(failed.mode, 'local')
})

test('目标非直接关联但多跳可达时不提前失败，完全不可达才失败', async t => {
  const a = await startNode(t, 'multihop-a')
  const b = await startNode(t, 'multihop-b')
  const c = await startNode(t, 'multihop-c')
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(c.base, c.linkToken)
  a.node.policyProvider = () => policy()
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  c.node.policyProvider = () => policy()
  c.node.workRunner = async () => ({ summary: '目标多跳完成', artifacts: [] })
  const created = await a.node.createTask({ title: '多跳目标', description: '目标隔着中继节点', targetNodeId: c.node.nodeId })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)

  const lonely = await startNode(t, 'multihop-lonely', { selectionMs: 30, taskDeadlineMs: 400 })
  const created2 = await lonely.node.createTask({ title: '不可达目标', description: '没有任何关联节点', targetNodeId: randomUUID() })
  const failed = await lonely.node.waitForTask(created2.taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
})

test('allowExecute=false 时源节点不本机执行但仍可发起广播自己的任务', async t => {
  const a = await startNode(t, 'exec-off-a')
  const b = await startNode(t, 'exec-off-b')
  a.node.policyProvider = () => policy({ allowExecute: false })
  a.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '源节点禁止执行', artifacts: [] } }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  b.node.workRunner = async () => ({ summary: '远端完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '禁止执行仍可广播', description: '源节点不能本机执行', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(aCalls, 0)
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)

  const selfTarget = await startNode(t, 'exec-off-self')
  selfTarget.node.policyProvider = () => policy({ allowExecute: false })
  selfTarget.node.workflowPlanProvider = ({ workflowName }) => planFor('任意')
  selfTarget.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  const created2 = await selfTarget.node.createTask({ title: '禁止执行定向本机', description: '目标是本机', targetNodeId: selfTarget.node.nodeId, workflowName: '任意' })
  const failed = await selfTarget.node.waitForTask(created2.taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'EXECUTION_DISABLED')
})

test('接收节点 allowForward=false 且不能接取时诊断性拒绝，不写任务状态', async t => {
  const warnings = []
  const a = await startNode(t, 'fwd-off-a', { selectionMs: 30, taskDeadlineMs: 700, logger: { info() {}, warn: message => warnings.push(String(message)) } })
  const b = await startNode(t, 'fwd-off-b', { selectionMs: 30, taskDeadlineMs: 700 })
  await connectAll(a, b)
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = () => notFound
  a.node.workRunner = async () => ({ summary: '源节点不应执行', artifacts: [] })
  b.node.policyProvider = () => policy({ allowForward: false })
  b.node.workflowPlanProvider = () => notFound
  b.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  const created = await a.node.createTask({ title: '无法接取也无法转发', description: '接收节点两个开关都不允许', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal((await b.node.listTasks()).length, 0)
  assert.ok(warnings.some(message => message.includes('诊断性拒绝')))
})

test('接收节点 allowExecute=false 但 allowForward=true 时只转发不接受', async t => {
  const a = await startNode(t, 'relay-a')
  const b = await startNode(t, 'relay-b')
  const c = await startNode(t, 'relay-c')
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(c.base, c.linkToken)
  let bCalls = 0
  a.node.policyProvider = () => policy()
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  b.node.policyProvider = () => policy({ allowExecute: false })
  b.node.workRunner = async () => { bCalls++; return { summary: '中继不应执行', artifacts: [] } }
  c.node.workRunner = async () => ({ summary: '末跳完成', artifacts: [] })
  const created = await a.node.createTask({ title: '只转发不执行', description: '中继节点禁止执行' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  assert.equal(bCalls, 0)
})

test('allowForward=false 不影响源节点发起自己的广播', async t => {
  const a = await startNode(t, 'self-start-a')
  const b = await startNode(t, 'self-start-b')
  a.node.policyProvider = () => policy({ allowForward: false })
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  b.node.workRunner = async () => ({ summary: '远端完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '自己发起不受转发开关限制', description: 'allowForward 只管转发收到的邀请' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
})

test('workflow-strict 源节点不本机执行，只广播自己的任务；定向本机则失败', async t => {
  const a = await startNode(t, 'strict-a')
  const b = await startNode(t, 'strict-b')
  a.node.policyProvider = () => policy({ workMode: 'workflow-strict' })
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '严格模式源节点不应执行', artifacts: [] } }
  b.node.workRunner = async () => ({ summary: '严格模式远端完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '严格模式广播', description: '无名称严格模式' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(aCalls, 0)
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)

  const selfTarget = await startNode(t, 'strict-self')
  selfTarget.node.policyProvider = () => policy({ workMode: 'workflow-strict' })
  selfTarget.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  const created2 = await selfTarget.node.createTask({ title: '严格模式定向本机', description: '目标是本机', targetNodeId: selfTarget.node.nodeId })
  const failed = await selfTarget.node.waitForTask(created2.taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'WORK_MODE_STRICT_SOURCE')
})

test('workflow-auto 只从过滤后候选中选择并绑定，不匹配或不回退通用 work', async t => {
  const a = await startNode(t, 'auto-a')
  const b = await startNode(t, 'auto-b')
  a.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  a.node.autoCandidateProvider = () => [{ id: 'wf-1', name: '流程一' }]
  a.node.workflowPlanProvider = ({ workflowId }) => workflowId === 'wf-1' ? planFor('流程一', { workflowId: 'wf-1', explicit: false }) : notFound
  a.node.fitAssessor = async () => ({ verdict: 'local', workflowMatched: true, matchedWorkflowId: 'wf-1', matchedWorkflowName: '流程一' })
  const workCalls = []
  a.node.workRunner = async work => { workCalls.push(work); return { summary: '自动绑定完成', artifacts: [] } }
  b.node.workRunner = async () => ({ summary: '不应远端执行', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '自动推断绑定', description: '必须从候选中选择' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(workCalls.length, 1)
  assert.deepEqual(task.selectedWorkflow, { nodeId: a.node.nodeId, workflowId: 'wf-1', workflowName: '流程一', revision: 2, selectedBy: 'node' })
  assert.equal(task.matchedWorkflowId, 'wf-1')
})

test('workflow-auto 选择不在候选中或无候选时广播，不回退通用 work', async t => {
  const a = await startNode(t, 'auto-miss-a')
  const b = await startNode(t, 'auto-miss-b')
  a.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  a.node.autoCandidateProvider = () => [{ id: 'wf-1', name: '流程一' }]
  a.node.workflowPlanProvider = () => notFound
  a.node.fitAssessor = async () => ({ verdict: 'local', workflowMatched: true, matchedWorkflowId: 'wf-x', matchedWorkflowName: '列表外' })
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '不得回退通用 work', artifacts: [] } }
  b.node.workRunner = async () => ({ summary: '远端通用完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '候选外选择', description: '模型选了列表外编号' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(aCalls, 0, '自动模式不得回退通用 work 本机执行')
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)

  const empty = await startNode(t, 'auto-empty-a')
  const peer = await startNode(t, 'auto-empty-b')
  empty.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  empty.node.autoCandidateProvider = () => []
  empty.node.workRunner = async () => ({ summary: '无候选不应执行', artifacts: [] })
  peer.node.workRunner = async () => ({ summary: '远端完成', artifacts: [] })
  await connectAll(empty, peer)
  const created2 = await empty.node.createTask({ title: '无候选广播', description: '没有获准候选' })
  const task2 = await empty.node.waitForTask(created2.taskId)
  assert.equal(task2.status, 'succeeded', JSON.stringify(task2.error))
  assert.equal(task2.attempt.grantedNodeId, peer.node.nodeId)
})

test('workflow-auto 适配推断抛错时失败且不广播', async t => {
  const a = await startNode(t, 'auto-err-a')
  const b = await startNode(t, 'auto-err-b')
  a.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  a.node.autoCandidateProvider = () => [{ id: 'wf-1', name: '流程一' }]
  a.node.fitAssessor = async () => { throw Object.assign(new Error('模型超时'), { code: 'FIT_ASSESSMENT_FAILED' }) }
  a.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  b.node.workRunner = async () => ({ summary: '不应远端执行', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '自动推断失败', description: '不应广播' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'FIT_ASSESSMENT_FAILED')
  assert.equal((await b.node.listTasks()).length, 0)
})

test('调度许可取自执行节点 applied 配置并传入 work，全程一致', async t => {
  const a = await startNode(t, 'sched-a')
  const b = await startNode(t, 'sched-b')
  a.node.policyProvider = () => policy({ schedulingGuidance: 'declared' })
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy({ schedulingGuidance: 'global' })
  const remoteWork = []
  b.node.workRunner = async work => { remoteWork.push(work); return { summary: '远端完成', artifacts: [] } }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '调度许可', description: '执行节点档位的调度许可' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(remoteWork.length, 1)
  assert.equal(remoteWork[0].schedulingGuidance, 'global', '必须使用执行节点自己的 applied 调度许可')

  const local = await startNode(t, 'sched-local')
  local.node.policyProvider = () => policy({ schedulingGuidance: 'declared' })
  const localWork = []
  local.node.workRunner = async work => { localWork.push(work); return { summary: '本机完成', artifacts: [] } }
  const created2 = await local.node.createTask({ title: '本机调度许可', description: '本机执行' })
  const task2 = await local.node.waitForTask(created2.taskId)
  assert.equal(task2.status, 'succeeded')
  assert.equal(localWork[0].schedulingGuidance, 'declared')
})

test('接取与开始之间绑定失效时以策略错误结束，不改道不回退', async t => {
  const a = await startNode(t, 'revoke-a')
  const b = await startNode(t, 'revoke-b')
  a.node.policyProvider = () => policy()
  a.node.workflowPlanProvider = () => notFound
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy()
  b.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  b.node.bindingValidator = () => ({ ok: false, code: 'WORKFLOW_BINDING_ARCHIVED', message: '绑定的工作流已归档。' })
  b.node.workRunner = async work => { await work.policyCheck(); return { summary: '不应执行', artifacts: [] } }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '绑定被撤', description: '接取后绑定失效', workflowName: '报告流程' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed', JSON.stringify(task.result))
  assert.equal(task.error.code, 'WORKFLOW_BINDING_INVALID')
  assert.equal(task.mode, 'network')
  assert.equal((await b.node.listTasks()).find(item => item.taskId === task.taskId)?.status, 'failed')
})

function createPolicyHarness() {
  const prompts = []
  const listeners = new Map()
  const registrations = []
  let turnReplies = []
  const emit = (event, ...args) => { for (const handler of [...(listeners.get(event) || [])]) handler(...args) }
  const agent = {
    session: { id: 'session-policy', seq: 0 },
    status: 'idle',
    ctx: { tools: { register(definition) { registrations.push({ agent, definition }); return () => {} } } },
    async whenIdle() {},
    followup({ content }) {
      prompts.push(content.filter(part => part?.type === 'text').map(part => part.text).join(''))
      const reply = turnReplies.shift() || {}
      this.session.seq++
      emit('session/event', this.session, { type: 'turn/start', seq: this.session.seq })
      for (const call of reply.toolCalls || []) {
        const registration = registrations.find(item => item.agent === agent && item.definition.name === FLOW_TOOL_NAME)
        registration.definition.execute(call.args ?? {}, {})
      }
      this.session.seq++
      emit('session/event', this.session, { type: 'assistant/message', seq: this.session.seq, data: { message: { content: [{ type: 'text', text: reply.text ?? '已完成。' }] } } })
      this.session.seq++
      emit('session/event', this.session, { type: 'turn/end', seq: this.session.seq, data: { reason: { kind: 'completed' } } })
    },
  }
  return {
    prompts,
    setReplies(replies) { turnReplies = [...replies] },
    ctx: {
      get: name => (name === 'agents'
        ? { async create() { return { agent, dispose: async () => {} } } }
        : name === 'agentPresets'
          ? { async resolve(id) { return { id } }, async mount() {} }
          : undefined),
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, [])
        listeners.get(event).push(handler)
        return () => {}
      },
    },
  }
}

test('runner 步骤边界调用 policyCheck：单轮一次、流程每节点一次、失败即终止', async () => {
  const dirs = { workspaceDir: 'C:\\tmp\\policy\\workspace', deliverablesDir: 'C:\\tmp\\policy\\workspace\\deliverables' }

  const harness = createPolicyHarness()
  const runner = createDshWorkRunner(harness.ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }) })
  let calls = 0
  const result = await runner({ title: 't', description: 'd', ...dirs, policyCheck: async () => { calls++ } })
  assert.equal(result.summary, '已完成。')
  assert.equal(calls, 1, '单轮任务在启动前复核一次')

  const flowHarness = createPolicyHarness()
  const flowRunner = createDshWorkRunner(flowHarness.ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }) })
  flowHarness.setReplies([{ text: '第一节点', toolCalls: [{ args: { conclusion: '下一步' } }] }, { text: '第二节点' }])
  let flowCalls = 0
  const flow = { name: '根', task: '根任务', outcomes: [{ label: '下一步', next: { name: '次', task: '次任务', outcomes: [] }, newSession: false }] }
  await flowRunner({ title: 't', description: 'd', ...dirs, flow, policyCheck: async () => { flowCalls++ } })
  assert.equal(flowCalls, 2, '流程任务在每个节点步骤边界复核')

  const failHarness = createPolicyHarness()
  const failRunner = createDshWorkRunner(failHarness.ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }) })
  await assert.rejects(
    () => failRunner({ title: 't', description: 'd', ...dirs, policyCheck: async () => { throw Object.assign(new Error('策略已收紧'), { code: 'WORK_POLICY_REVOKED' }) } }),
    error => error.code === 'WORK_POLICY_REVOKED',
  )
  assert.equal(failHarness.prompts.length, 0, '策略复核失败时不得启动执行')
})

test('接收节点 workflow-auto 时只从源节点获准候选中选择并绑定，不匹配不接受', async t => {
  const a = await startNode(t, 'recv-auto-a')
  const b = await startNode(t, 'recv-auto-b')
  a.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  a.node.autoCandidateProvider = () => []
  a.node.workRunner = async () => ({ summary: '源节点不应执行', artifacts: [] })
  b.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  const sharedId = `workflow-${stableUuid('共享流程')}`
  b.node.autoCandidateProvider = ({ callerNodeId }) => callerNodeId === a.node.nodeId ? [{ id: sharedId, name: '共享流程' }] : []
  b.node.workflowPlanProvider = ({ workflowId, callerNodeId }) => workflowId === sharedId ? planFor('共享流程', { workflowId: sharedId, callerNodeId, explicit: false }) : notFound
  b.node.fitAssessor = async () => ({ verdict: 'local', workflowMatched: true, matchedWorkflowId: sharedId, matchedWorkflowName: '共享流程' })
  const remoteWork = []
  b.node.workRunner = async work => { remoteWork.push(work); return { summary: '远端自动绑定完成', artifacts: [] } }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '远端自动绑定', description: '接收节点必须从源节点获准候选中选择' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.deepEqual(task.selectedWorkflow, { nodeId: b.node.nodeId, workflowId: sharedId, workflowName: '共享流程', revision: 2, selectedBy: 'node' })
  assert.equal(remoteWork.length, 1)

  const a2 = await startNode(t, 'recv-auto-miss-a')
  const b2 = await startNode(t, 'recv-auto-miss-b')
  a2.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  a2.node.autoCandidateProvider = () => []
  a2.node.workRunner = async () => ({ summary: '源节点不应执行', artifacts: [] })
  b2.node.policyProvider = () => policy({ workMode: 'workflow-auto' })
  b2.node.autoCandidateProvider = () => [{ id: stableUuid('共享流程'), name: '共享流程' }]
  b2.node.workflowPlanProvider = () => notFound
  b2.node.fitAssessor = async () => ({ verdict: 'local', workflowMatched: true, matchedWorkflowId: randomUUID(), matchedWorkflowName: '列表外' })
  b2.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  await connectAll(a2, b2)
  const created2 = await a2.node.createTask({ title: '远端自动不匹配', description: '模型选了候选外编号' })
  const failed = await a2.node.waitForTask(created2.taskId, { timeoutMs: 9000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal((await b2.node.listTasks()).length, 0)
})

test('接收节点 workflow-strict 时不接受无名称通用任务', async t => {
  const a = await startNode(t, 'recv-strict-a')
  const b = await startNode(t, 'recv-strict-b')
  a.node.policyProvider = () => policy()
  a.node.fitAssessor = async () => ({ verdict: 'forward', workflowMatched: false })
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy({ workMode: 'workflow-strict' })
  b.node.workRunner = async () => ({ summary: '严格模式不应接受', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '严格接收方', description: '接收节点处于严格模式' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 9000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal((await b.node.listTasks()).length, 0)
})

test('策略收紧在步骤边界生效：模式变化后无名称任务不能继续，显式名称任务不受影响', async t => {
  const a = await startNode(t, 'mode-tighten')
  const current = { workMode: 'resource', allowForward: true, allowExecute: true, schedulingGuidance: 'inferred' }
  a.node.policyProvider = () => ({ ...current })
  a.node.workRunner = async work => {
    current.workMode = 'workflow-strict'
    await work.policyCheck()
    return { summary: '不应到达这里', artifacts: [] }
  }
  const created = await a.node.createTask({ title: '通用任务', description: '执行前模式收紧' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'WORK_POLICY_REVOKED')

  const b = await startNode(t, 'mode-exempt-named')
  b.node.policyProvider = () => policy({ workMode: 'workflow-strict' })
  b.node.workflowPlanProvider = ({ workflowName }) => workflowName === '报告流程' ? planFor('报告流程') : notFound
  const workCalls = []
  b.node.workRunner = async work => { workCalls.push(work); await work.policyCheck(); return { summary: '名称任务完成', artifacts: [] } }
  const created2 = await b.node.createTask({ title: '严格模式名称任务', description: '显式名称不受模式收紧影响', workflowName: '报告流程' })
  const task2 = await b.node.waitForTask(created2.taskId)
  assert.equal(task2.status, 'succeeded', JSON.stringify(task2.error))
  assert.equal(workCalls.length, 1)
})

test('allowExecute=false 时无名称通用任务不本机执行：无目标广播，目标本机失败', async t => {
  const a = await startNode(t, 'generic-exec-off-a')
  const b = await startNode(t, 'generic-exec-off-b')
  a.node.policyProvider = () => policy({ allowExecute: false })
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '源节点禁止执行', artifacts: [] } }
  b.node.policyProvider = () => policy()
  b.node.workRunner = async () => ({ summary: '远端完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '禁止执行广播', description: '无名称通用任务' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(aCalls, 0)
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)

  const selfTarget = await startNode(t, 'generic-exec-off-self')
  selfTarget.node.policyProvider = () => policy({ allowExecute: false })
  selfTarget.node.workRunner = async () => ({ summary: '不应执行', artifacts: [] })
  const created2 = await selfTarget.node.createTask({ title: '禁止执行定向本机', description: '无名称通用任务', targetNodeId: selfTarget.node.nodeId })
  const failed = await selfTarget.node.waitForTask(created2.taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'EXECUTION_DISABLED')
})

test('无名称任务的适配上下文排除 explicit-only：resource 模式与远端均传 autoOnly', async t => {
  const a = await startNode(t, 'autoonly-a')
  const b = await startNode(t, 'autoonly-b')
  const fitInputs = []
  a.node.policyProvider = () => policy()
  a.node.fitAssessor = async input => { fitInputs.push({ ...input, where: 'source' }); return { verdict: 'forward', workflowMatched: false } }
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy()
  b.node.fitAssessor = async input => { fitInputs.push({ ...input, where: 'remote' }); return { verdict: 'local', workflowMatched: false } }
  b.node.workRunner = async () => ({ summary: '远端完成', artifacts: [] })
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '无名称资源任务', description: '适配上下文不得包含 explicit-only' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  const sourceInput = fitInputs.find(item => item.where === 'source')
  const remoteInput = fitInputs.find(item => item.where === 'remote')
  assert.equal(remoteInput.callerNodeId, a.node.nodeId, '远端适配评估的 caller 必须是源节点')
  assert.ok(sourceInput, '源节点适配评估必须被调用')
  assert.equal(sourceInput.autoOnly, true, 'resource 模式无名称的源端适配上下文必须排除 explicit-only')
  assert.ok(remoteInput, '远端适配评估必须被调用')
  assert.equal(remoteInput.autoOnly, true, 'resource 模式无名称的远端适配上下文必须排除 explicit-only')
})

test('遗留 workflowId 本机路径同样受执行许可与绑定复核约束', async t => {
  const legacyId = stableUuid('遗留流程')
  const gate = async () => ({ workflow: 'work', workflowId: legacyId, workflowRevision: 1, workflowName: '遗留流程', effectivePermissions: [], selfChecked: true, workResources: [], flow: null })
  const a = await startNode(t, 'legacy-id-a')
  a.node.workflowGate = gate
  a.node.policyProvider = () => policy({ allowExecute: false })
  let aCalls = 0
  a.node.workRunner = async () => { aCalls++; return { summary: '不应执行', artifacts: [] } }
  const created = await a.node.createTask({ title: '遗留编号', description: '本机便捷路径', workflowId: legacyId })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'EXECUTION_DISABLED')
  assert.equal(aCalls, 0, 'allowExecute=false 时遗留路径不得本机执行')

  const b = await startNode(t, 'legacy-id-b')
  b.node.workflowGate = gate
  b.node.policyProvider = () => policy()
  b.node.bindingValidator = () => ({ ok: false, code: 'WORKFLOW_BINDING_ARCHIVED', message: '绑定的工作流已归档。' })
  b.node.workRunner = async work => { await work.policyCheck(); return { summary: '不应执行', artifacts: [] } }
  const created2 = await b.node.createTask({ title: '遗留编号复核', description: '步骤边界绑定失效', workflowId: legacyId })
  const task2 = await b.node.waitForTask(created2.taskId)
  assert.equal(task2.status, 'failed')
  assert.equal(task2.error.code, 'WORKFLOW_BINDING_INVALID')

  const c = await startNode(t, 'legacy-id-c')
  c.node.workflowGate = gate
  c.node.policyProvider = () => policy()
  c.node.bindingValidator = () => ({ ok: true })
  const workCalls = []
  c.node.workRunner = async work => { workCalls.push(work); await work.policyCheck(); return { summary: '遗留路径完成', artifacts: [] } }
  const created3 = await c.node.createTask({ title: '遗留编号正常', description: '许可与绑定均有效', workflowId: legacyId })
  const task3 = await c.node.waitForTask(created3.taskId)
  assert.equal(task3.status, 'succeeded', JSON.stringify(task3.error))
  assert.equal(workCalls.length, 1)
  assert.equal(task3.workflowMatched, true)
})

async function readyCapabilityConfig(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-targeting-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = new NodeConfiguration({ rootDir: root, nodeId: 'cfg-node', secretStore: memorySecrets(), modelCatalog: async () => ({ defaultSelection: { provider: 'p', model: 'm' }, models: [] }), modelProbe: async () => ({ ok: true, message: 'test' }) })
  await config.init()
  const repo = join(root, 'repo'); await mkdir(repo, { recursive: true })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, resources: [{ id: 'source', name: '源码', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  await config.checkNode()
  await config.apply({ expectedRevision: saved.desired.revision })
  const publish = async input => {
    const draft = await config.saveWorkflow({ description: '测试', resources: [], permissions: [], ...input })
    return config.publishWorkflow(draft.id)
  }
  await publish({ name: '公开流程', description: 'd', access: { scope: 'public' } })
  await publish({ name: '显式专用流程', description: 'd', access: { scope: 'explicit' } })
  return config
}

test('resource 无名称与远端无名称的模型摘要不含 explicit-only 工作流', async t => {
  const config = await readyCapabilityConfig(t)
  const a = await startNode(t, 'summary-source')
  const b = await startNode(t, 'summary-remote')
  const contexts = []
  a.node.policyProvider = () => policy()
  a.node.fitAssessor = async input => {
    contexts.push({ where: 'source-fit', context: config.localCapabilityContext({ callerNodeId: input.callerNodeId || null, autoOnly: input.autoOnly === true }) })
    return { verdict: 'forward', workflowMatched: false }
  }
  a.node.workRunner = async () => { throw new Error('源节点不应执行') }
  b.node.policyProvider = () => policy()
  b.node.fitAssessor = async input => {
    contexts.push({ where: 'remote-fit', context: config.localCapabilityContext({ callerNodeId: input.callerNodeId || null, autoOnly: input.autoOnly === true }) })
    return { verdict: 'local', workflowMatched: false }
  }
  b.node.workRunner = async work => {
    contexts.push({ where: 'remote-worker', context: config.localCapabilityContext({ callerNodeId: work.sourceNodeId || null, autoOnly: true }) })
    return { summary: '远端完成', artifacts: [] }
  }
  await connectAll(a, b)
  const created = await a.node.createTask({ title: '无名称摘要任务', description: '摘要不得包含 explicit-only' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.ok(contexts.some(item => item.where === 'source-fit'))
  assert.ok(contexts.some(item => item.where === 'remote-fit'))
  assert.ok(contexts.some(item => item.where === 'remote-worker'))
  for (const entry of contexts) {
    assert.ok(entry.context.workflows.some(item => item.name === '公开流程'), entry.where + ' 应包含公开工作流')
    assert.equal(entry.context.workflows.some(item => item.name === '显式专用流程'), false, entry.where + ' 摘要不得包含 explicit-only 工作流')
  }
})

test('非 work 工作流携带 workflowName 在提交时直接拒绝', async t => {
  const a = await startNode(t, 'name-l1')
  for (const workflow of ['probe', 'file-echo', 'fail']) {
    await assert.rejects(
      () => a.node.createTask({ title: '携带名称', description: 'd', workflow, workflowName: '报告流程' }),
      error => error.code === 'WORKFLOW_NAME_NOT_APPLICABLE',
      workflow + ' 必须拒绝 workflowName',
    )
  }
  const created = await a.node.createTask({ title: '通用任务带名称', description: 'd', workflowName: '不存在的名称' })
  const task = await a.node.waitForTask(created.taskId)
  assert.equal(task.status, 'failed', 'work 任务带名称仍可提交，仅在执行判定中失败')
})
