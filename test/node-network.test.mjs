import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { randomBytes } from 'node:crypto'
import { NodeService, DEFAULT_CONFIG } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

async function startNode(t, name, { acceptWorkflows = [], acceptDecisionMs = 40 } = {}) {
  const temp = await mkdtemp(join(tmpdir(), `dsh-node-network-${name}-`))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: {
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      offerTtlMs: 1200,
      taskDeadlineMs: 5000,
      maxHops: 3,
      acceptWorkflows,
    },
    logger: { info() {}, warn() {} },
    secretStore: secrets,
    ...(acceptDecisionMs === null ? {} : { acceptDecisionMs }),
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
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { node, server, base, temp, secrets, linkToken }
}

async function connectAll(t, a, b) {
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
}

async function waitUntilAttempt(node, taskId) {
  for (let i = 0; i < 400; i++) {
    const task = node.getTask(taskId)
    if (task?.attempt) return task.attempt
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('等待任务邀请超时')
}

function candidateAccept(attempt) {
  return { offerId: attempt.offerId, attemptId: attempt.attemptId, nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:9', peerToken: randomBytes(32).toString('base64url') }
}

test('多跳探针直连回源，动态节点持久化并可重连', async t => {
  const a = await startNode(t, 'a', { acceptWorkflows: [] })
  const b = await startNode(t, 'b', { acceptWorkflows: [] })
  const c = await startNode(t, 'c', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)

  const created = await a.node.createTask({
    title: '跨节点探测',
    description: '接受探测指令 探测回复 好',
    workflow: 'probe',
    mode: 'network',
    probeReply: '好',
    offerTtlMs: 2000,
    taskDeadlineMs: 5000,
    maxHops: 2,
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 6000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(task.result.summary, '好')
  assert.equal(a.node.getTask(created.taskId).attempt.grantedNodeId, c.node.nodeId)
  assert.ok(a.node.listPeers().some(peer => peer.nodeId === c.node.nodeId))
  assert.ok(c.node.listPeers().some(peer => peer.nodeId === a.node.nodeId))
  assert.equal(b.node.getTask(created.taskId), null)

  const restarted = new NodeService({ rootDir: a.node.rootDir, secretStore: a.secrets, logger: { info() {}, warn() {} } })
  await restarted.init()
  assert.ok(restarted.listPeers().some(peer => peer.nodeId === c.node.nodeId))
  await restarted.reconnectPeers()
  assert.ok(restarted.listPeers().some(peer => peer.nodeId === c.node.nodeId && peer.online === true))
  await restarted.dispose()
})

test('超跳数邀请不会到达远端节点并返回结构化失败', async t => {
  const a = await startNode(t, 'a2', { acceptWorkflows: [] })
  const b = await startNode(t, 'b2', { acceptWorkflows: [] })
  const c = await startNode(t, 'c2', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)

  const before = (await c.node.listTasks()).length
  const created = await a.node.createTask({
    title: '不可达任务', description: '探测', workflow: 'probe', mode: 'network',
    probeReply: '不应执行', offerTtlMs: 350, taskDeadlineMs: 2000, maxHops: 1,
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 3000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal((await c.node.listTasks()).length, before)
})

test('多个候选同时接受时源节点只授予一个', async t => {
  const a = await startNode(t, 'a3', { acceptWorkflows: [] })
  const b = await startNode(t, 'b3', { acceptWorkflows: ['probe'] })
  const c = await startNode(t, 'c3', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, a, c)

  const created = await a.node.createTask({
    title: '唯一授予', description: '探测', workflow: 'probe', mode: 'network',
    probeReply: '好', offerTtlMs: 1500, taskDeadlineMs: 4000, maxHops: 1,
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  const granted = task.attempt.grantedNodeId
  assert.ok([b.node.nodeId, c.node.nodeId].includes(granted))
  const remoteOnB = await exists(join(b.node.rootDir, 'remote', a.node.nodeId, created.taskId))
  const remoteOnC = await exists(join(c.node.rootDir, 'remote', a.node.nodeId, created.taskId))
  assert.equal(Number(remoteOnB) + Number(remoteOnC), 1)
})

test('执行节点下载输入并直连上传回显文件', async t => {
  const a = await startNode(t, 'a4', { acceptWorkflows: [] })
  const b = await startNode(t, 'b4', { acceptWorkflows: [] })
  const c = await startNode(t, 'c4', { acceptWorkflows: ['file-echo'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)

  const created = await a.node.createTask({
    title: '文件回显', description: '下载输入并回传', workflow: 'file-echo', mode: 'network',
    offerTtlMs: 2000, taskDeadlineMs: 6000, maxHops: 2,
    attachments: [{ name: 'hello.txt', mimeType: 'text/plain', data: Buffer.from('hello-file') }],
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 7000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.result.artifacts.length, 1)
  assert.equal(task.result.artifacts[0].name, 'hello.txt')
  const output = task.files.find(file => file.role === 'output')
  assert.ok(output)
  const bytes = Buffer.from(await (await fetch(`${a.base}/tasks/${created.taskId}/files/${output.fileId}`)).arrayBuffer())
  assert.equal(bytes.toString(), 'hello-file')
})

test('获授节点返回失败后源任务失败且不自动生成新任务', async t => {
  const a = await startNode(t, 'a5', { acceptWorkflows: [] })
  const b = await startNode(t, 'b5', { acceptWorkflows: [] })
  const c = await startNode(t, 'c5', { acceptWorkflows: ['fail'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)

  const before = (await a.node.listTasks()).length
  const created = await a.node.createTask({
    title: '远端失败', description: '执行失败', workflow: 'fail', mode: 'network',
    offerTtlMs: 1500, taskDeadlineMs: 4000, maxHops: 2,
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'EXECUTION_FAILED')
  assert.equal((await a.node.listTasks()).length, before + 1)
})
test('已过期邀请被节点直接丢弃且不继续转发', async t => {
  const a = await startNode(t, 'a6', { acceptWorkflows: [] })
  const b = await startNode(t, 'b6', { acceptWorkflows: ['probe'] })
  const c = await startNode(t, 'c6', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)
  const before = (await c.node.listTasks()).length
  const taskId = randomUUID()
  const peerCredential = await a.node.getOutboundCredential(b.node.nodeId)
  const response = await fetch(`${b.base}/api/node/v1/offers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + peerCredential },
    body: JSON.stringify({
      hopCount: 1,
      previousHop: a.node.nodeId,
      offer: {
        protocolVersion: 1,
        offerId: randomUUID(),
        taskId,
        attemptId: randomUUID(),
        source: { nodeId: a.node.nodeId, baseUrl: a.base, protocolVersion: 1 },
        title: '过期任务',
        description: '不应执行',
        workflow: 'probe',
        probeReply: '不应返回',
        sourceAssessment: { summary: 'test' },
        files: [],
        createdAt: new Date(Date.now() - 5000).toISOString(),
        offerExpiresAt: new Date(Date.now() - 1000).toISOString(),
        taskDeadline: new Date(Date.now() + 5000).toISOString(),
        maxHops: 2,
      },
    }),
  })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.reason, 'EXPIRED')
  assert.equal(result.forwarded, false)
  assert.equal((await c.node.listTasks()).length, before)
})

test('节点协议拒绝未关联请求，已关联节点的身份和邀请凭据可用', async t => {
  const a = await startNode(t, 'auth-a')
  const b = await startNode(t, 'auth-b')
  assert.equal((await fetch(`${b.base}/api/node/v1/identity`)).status, 401)
  assert.equal((await fetch(`${b.base}/api/node/v1/offers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  assert.equal((await fetch(`${b.base}/api/node/v1/identity`, { headers: { authorization: 'Bearer wrong-' + 'z'.repeat(40) } })).status, 401)
  assert.equal(JSON.stringify(await a.node.peersView()).includes(a.linkToken), false)

  await a.node.addPeer(b.base, b.linkToken)
  const token = await a.node.getOutboundCredential(b.node.nodeId)
  assert.ok(token)
  const identity = await fetch(`${b.base}/api/node/v1/identity`, { headers: { authorization: 'Bearer ' + token } })
  assert.equal(identity.status, 200)
  assert.equal((await identity.json()).nodeId, b.node.nodeId)
})

test('默认决策窗口覆盖到 offer 有效期，未自检候选先到仍等待并授予后来已完成自检的候选', async t => {
  const a = await startNode(t, 'prefer-a', { acceptDecisionMs: null })
  const b = await startNode(t, 'prefer-b', { acceptWorkflows: ['probe'] })
  const c = await startNode(t, 'prefer-c', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, a, c)
  b.node.selfCheckProvider = () => true
  const originalFetchB = b.node.fetchImpl
  b.node.fetchImpl = async (url, init) => {
    if (String(url).includes('/accept')) await new Promise(resolve => setTimeout(resolve, 180))
    return originalFetchB(url, init)
  }
  let offerBody = null
  const originalFetchA = a.node.fetchImpl
  a.node.fetchImpl = async (url, init) => {
    if (String(url).includes('/api/node/v1/offers') && typeof init.body === 'string') offerBody = init.body
    return originalFetchA(url, init)
  }
  const created = await a.node.createTask({ title: '自检偏好', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 1 })
  assert.equal(created.selfChecked, false)
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 10000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.equal(task.attempt.candidateSelfChecked, true)
  assert.equal(task.selfChecked, true)
  assert.equal(JSON.parse(offerBody).offer.selfChecked, false)
  const stored = JSON.parse(await readFile(join(a.node.tasksDir, created.taskId, 'task.json'), 'utf8'))
  assert.equal(stored.selfChecked, true)
  await new Promise(resolve => setTimeout(resolve, 350))
})

test('全部候选未自检时授予最早到达者，重复或迟到请求被 409 拒绝', async t => {
  const a = await startNode(t, 'first-a', { acceptDecisionMs: 60 })
  const created = await a.node.createTask({ title: '顺序授予', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 0 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  const first = a.node.handleAccept(created.taskId, candidateAccept(attempt))
  const second = a.node.handleAccept(created.taskId, candidateAccept(attempt))
  const granted = await first
  assert.ok(granted?.grant)
  const late = await second.then(result => ({ result }), error => ({ error }))
  assert.equal(late.error?.code, 'ALREADY_GRANTED')
  assert.equal(late.error?.status, 409)
  const view = a.node.getTask(created.taskId)
  assert.equal(view.attempt.grantedNodeId, view.attempt.candidateNodeId)
  assert.equal(view.attempt.candidateSelfChecked, false)
  assert.equal(view.selfChecked, false)
  await assert.rejects(() => a.node.handleAccept(created.taskId, candidateAccept(attempt)), error => error.code === 'ALREADY_GRANTED' && error.status === 409)
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('dispose 拒绝待决的接受请求并清空队列', async t => {
  const a = await startNode(t, 'dispose-a', { acceptDecisionMs: 5000 })
  const created = await a.node.createTask({ title: '待决接受', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 0 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  await new Promise(resolve => setTimeout(resolve, 60))
  const pending = a.node.handleAccept(created.taskId, candidateAccept(attempt))
  await a.node.dispose()
  await assert.rejects(() => pending, error => error.code === 'NODE_SERVICE_DISPOSED' && error.status === 503)
  assert.equal(a.node.pendingAccepts.size, 0)
  assert.equal(a.node.getTask(created.taskId).attempt.grantedNodeId, null)
})

test('默认窗口下待决候选在 offer 到期时按到达顺序获授，到期后的新接受被拒绝', async t => {
  const a = await startNode(t, 'expire-a', { acceptDecisionMs: null })
  const created = await a.node.createTask({ title: '到期获授', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', offerTtlMs: 260, taskDeadlineMs: 15000, maxHops: 0 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  const candidate = candidateAccept(attempt)
  const granted = await a.node.handleAccept(created.taskId, candidate)
  assert.ok(granted?.grant)
  const view = a.node.getTask(created.taskId)
  assert.equal(view.status, 'running')
  assert.equal(view.attempt.grantedNodeId, candidate.nodeId)
  assert.equal(view.attempt.candidateSelfChecked, false)
  assert.equal(view.selfChecked, false)
  await assert.rejects(() => a.node.handleAccept(created.taskId, candidateAccept(attempt)), error => error.code === 'OFFER_EXPIRED' && error.status === 409)
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('offer 到期且没有任何候选尝试时任务失败', async t => {
  const a = await startNode(t, 'none-a', { acceptDecisionMs: null })
  const created = await a.node.createTask({ title: '无人接单', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', offerTtlMs: 120, taskDeadlineMs: 5000, maxHops: 0 })
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 3000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal(failed.attempt.grantedNodeId, null)
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('acceptDecisionMs 默认跟随 offer 有效期，显式覆盖可到分钟级且不被截到 5 秒', () => {
  assert.equal(DEFAULT_CONFIG.offerTtlMs, 5 * 60 * 1000)
  const defaults = new NodeService({ rootDir: 'unused-timing-root' })
  assert.equal(defaults.acceptDecisionMs, null)
  assert.equal(new NodeService({ rootDir: 'unused-timing-root', acceptDecisionMs: 120000 }).acceptDecisionMs, 120000)
  assert.equal(new NodeService({ rootDir: 'unused-timing-root', acceptDecisionMs: 0 }).acceptDecisionMs, 0)
  assert.equal(new NodeService({ rootDir: 'unused-timing-root', acceptDecisionMs: 999999999 }).acceptDecisionMs, 86400000)
  assert.equal(new NodeService({ rootDir: 'unused-timing-root', acceptDecisionMs: -5 }).acceptDecisionMs, 0)
})

test('候选 accept 请求超时跟随 offer 剩余有效期而不是固定 5 秒', async () => {
  const candidate = new NodeService({ rootDir: 'unused-timing-root' })
  candidate.nodeId = randomUUID()
  candidate.configData = { publicBaseUrl: '' }
  let capturedTimeout = null
  candidate.postJson = async (url, payload, timeoutMs) => { capturedTimeout = timeoutMs; return { grant: null } }
  const accepted = await candidate.acceptFromSource({ taskId: randomUUID(), offerId: randomUUID(), attemptId: randomUUID(), source: { nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:1' }, offerExpiresAt: new Date(Date.now() + 180000).toISOString(), offerToken: 'x'.repeat(40) })
  assert.equal(accepted, false)
  assert.ok(capturedTimeout >= 179000 && capturedTimeout <= 190000, 'timeout=' + capturedTimeout)
})
