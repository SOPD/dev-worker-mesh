import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID, randomBytes } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

async function waitUntil(read, { timeoutMs = 4000, intervalMs = 10 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await read()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error('等待条件超时')
}

async function startNode(t, name, { acceptWorkflows = [], selectionMs = 40, taskDeadlineMs = 5000 } = {}) {
  const temp = await mkdtemp(join(tmpdir(), `dsh-node-recovery-${name}-`))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs, taskDeadlineMs, acceptWorkflows },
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
      }
      else res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  await node.setPublicBaseUrl(base)
  t.after(async () => {
    try { await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }) }
    finally {
      try { await node.dispose() }
      finally { await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
    }
  })
  return { node, server, base, temp, secrets, linkToken }
}

async function restartNode(t, source, name) {
  const secrets = source.secrets
  const node = new NodeService({ rootDir: source.node.rootDir, defaultConfig: {}, logger: { info() {}, warn() {} }, secretStore: secrets })
  await node.init()
  t.after(() => node.dispose())
  return { node, secrets }
}

async function connectPeers(a, b) {
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
}

function candidateAccept(attempt) {
  return { offerId: attempt.offerId, attemptId: attempt.attemptId, nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:9', peerToken: randomBytes(32).toString('base64url'), selfChecked: true }
}

test('广播邀请把对端拒绝原因写入 dispatchResults 并可从任务视图与持久化读取', async t => {
  const a = await startNode(t, 'dr-a', { acceptWorkflows: ['probe'] })
  const b = await startNode(t, 'dr-b', { acceptWorkflows: [] })
  await connectPeers(a, b)
  const created = await a.node.createTask({ title: '拒绝原因', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 50, taskDeadlineMs: 2500 })
  const withResults = await waitUntil(() => {
    const task = a.node.getTask(created.taskId)
    return task?.attempt?.dispatchResults?.length ? task : null
  })
  const entry = withResults.attempt.dispatchResults.find(item => item.nodeId === b.node.nodeId)
  assert.ok(entry, '应包含对端派发结果')
  assert.equal(entry.delivered, true)
  assert.equal(entry.accepted, false)
  assert.equal(entry.forwarded, false)
  assert.equal(entry.forwardedCount, 0)
  assert.equal(entry.reason, 'WORKFLOW_NOT_ACCEPTED')
  assert.equal(withResults.status, 'dispatching', '记录派发结果不应提前改变任务状态')
  assert.equal(withResults.attempt.offerTokenHash, undefined, '任务视图不得暴露邀请凭据散列')
  const persisted = await waitUntil(async () => {
    const raw = await readFile(join(a.node.rootDir, 'tasks', created.taskId, 'state.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed.attempt?.dispatchResults?.length ? parsed : null
  })
  assert.equal(persisted.attempt.dispatchResults.find(item => item.nodeId === b.node.nodeId).reason, 'WORKFLOW_NOT_ACCEPTED')
  assert.ok(persisted.attempt.offerTokenHash, 'state.json 仍保留邀请凭据散列')
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
})

test('对端诊断性拒绝写入 diagnosticRejections 且任务仍等到截止时间', async t => {
  const a = await startNode(t, 'dgm-a', { acceptWorkflows: ['probe'] })
  const b = await startNode(t, 'dgm-b', { acceptWorkflows: [] })
  b.node.policyProvider = () => ({ allowForward: false, allowExecute: true })
  await connectPeers(a, b)
  const created = await a.node.createTask({ title: '诊断拒绝', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 50, taskDeadlineMs: 2500 })
  const withRejection = await waitUntil(() => {
    const task = a.node.getTask(created.taskId)
    return task?.attempt?.diagnosticRejections?.length ? task : null
  })
  const rejection = withRejection.attempt.diagnosticRejections.find(item => item.nodeId === b.node.nodeId)
  assert.ok(rejection, '应记录诊断性拒绝')
  assert.equal(rejection.code, 'WORKFLOW_NOT_ACCEPTED')
  assert.ok(rejection.at)
  assert.equal(withRejection.status, 'dispatching')
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
})

test('源节点在分发中重启后任务仍会在任务截止时间失败', async t => {
  const a = await startNode(t, 'rr-a', { acceptWorkflows: ['probe'] })
  const b = await startNode(t, 'rr-b', { acceptWorkflows: [] })
  await connectPeers(a, b)
  const created = await a.node.createTask({ title: '重启分发', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 40, taskDeadlineMs: 3000 })
  await waitUntil(() => a.node.getTask(created.taskId)?.attempt?.dispatchResults?.length ? true : null)
  await a.node.dispose()
  const restarted = await restartNode(t, a, 'rr-a2')
  const mid = restarted.node.getTask(created.taskId)
  assert.equal(mid.status, 'dispatching', '重启后未到截止时间应保持分发中而不是静默卡死或提前失败')
  assert.equal(mid.attempt.dispatchResults.find(item => item.nodeId === b.node.nodeId)?.reason, 'WORKFLOW_NOT_ACCEPTED')
  const failed = await restarted.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
})

test('已授予任务在源节点重启后到期以 EXECUTION_TIMEOUT 失败', async t => {
  const a = await startNode(t, 'rg-a', { acceptWorkflows: ['probe'] })
  const b = await startNode(t, 'rg-b', { acceptWorkflows: [] })
  await connectPeers(a, b)
  const created = await a.node.createTask({ title: '重启执行', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 0, taskDeadlineMs: 2500 })
  const attempt = await waitUntil(() => {
    const task = a.node.getTask(created.taskId)
    return task?.attempt?.status === 'offered' ? task.attempt : null
  })
  await waitUntil(async () => a.node.getTask(created.taskId)?.attempt?.dispatchResults?.length ? true : null)
  const accepted = await a.node.handleAccept(created.taskId, candidateAccept(attempt))
  assert.ok(accepted.grant?.attemptToken, '候选应直接获授')
  assert.equal(a.node.getTask(created.taskId).status, 'running')
  await a.node.dispose()
  const restarted = await restartNode(t, a, 'rg-a2')
  assert.equal(restarted.node.getTask(created.taskId).status, 'running', '重启后未到执行截止时间应保持运行中')
  const failed = await restarted.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'EXECUTION_TIMEOUT')
})

test('无邀请或排队中的非终态任务在重启后以 NODE_RESTARTED 终止', async t => {
  const a = await startNode(t, 'rn-a', { acceptWorkflows: ['probe'] })
  const taskId = randomUUID()
  const dir = join(a.node.rootDir, 'tasks', taskId)
  const createdAt = new Date().toISOString()
  await (await import('node:fs/promises')).mkdir(join(dir, 'input'), { recursive: true })
  await (await import('node:fs/promises')).mkdir(join(dir, 'output'), { recursive: true })
  await (await import('node:fs/promises')).mkdir(join(dir, 'workspace'), { recursive: true })
  await (await import('node:fs/promises')).mkdir(join(dir, 'tmp'), { recursive: true })
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(dir, 'task.json'), JSON.stringify({ schemaVersion: 1, taskId, title: '孤儿任务', description: '排队中', workflow: 'probe', mode: 'network', targetNodeId: null, workflowName: null, selfChecked: true, sourceNodeId: a.node.nodeId, trigger: { kind: 'api' }, selectionMs: 40, taskDeadlineMs: 60000, createdAt, expiresAt: new Date(Date.now() + 60000).toISOString(), files: [] }))
  await writeFile(join(dir, 'state.json'), JSON.stringify({ schemaVersion: 1, status: 'queued', createdAt, updatedAt: createdAt, startedAt: null, finishedAt: null, attempt: null, result: null, error: null }))
  await a.node.dispose()
  const restarted = await restartNode(t, a, 'rn-a2')
  const failed = await restarted.node.waitForTask(taskId, { timeoutMs: 3000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NODE_RESTARTED')
})
