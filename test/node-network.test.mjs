import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID, randomBytes } from 'node:crypto'
import { NodeService, DEFAULT_CONFIG, computeBroadcastTargets } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'
import { createSeenNodes, hasSeenNode, normalizeSeenNodes } from '../lib/propagation-filter.mjs'

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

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

function authorized(token) {
  return { authorization: 'Bearer ' + token }
}

async function startNode(t, name, { acceptWorkflows = [], selectionMs = 40, taskDeadlineMs = 5000, recordTraffic = false } = {}) {
  const temp = await mkdtemp(join(tmpdir(), `dsh-node-network-${name}-`))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const traffic = []
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: {
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      selectionMs,
      taskDeadlineMs,
      acceptWorkflows,
    },
    logger: { info() {}, warn() {} },
    secretStore: secrets,
    fetchImpl: recordTraffic ? async (url, init) => {
      traffic.push({ url: String(url), method: init.method || 'GET', body: typeof init.body === 'string' ? init.body : null })
      return fetch(url, init)
    } : undefined,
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
  return { node, server, base, temp, secrets, linkToken, traffic }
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
  const a = await startNode(t, 'multi-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'multi-b', { acceptWorkflows: [], recordTraffic: true })
  const c = await startNode(t, 'multi-c', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)
  let attemptToken = ''
  const originalExecuteC = c.node.executeRemoteTask.bind(c.node)
  c.node.executeRemoteTask = async (offer, grant) => { attemptToken = grant.attemptToken; return originalExecuteC(offer, grant) }
  const created = await a.node.createTask({ title: '多跳探针', description: '验证链式转发', workflow: 'probe', mode: 'network', probeReply: '好' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  assert.equal(task.sourceNodeId, a.node.nodeId)
  assert.equal(task.mode, 'network')
  const viewResponse = await fetch(a.base + '/api/node-tasks/' + created.taskId)
  assert.equal(viewResponse.status, 200)
  const view = await viewResponse.json()
  assert.equal(view.task.taskId, created.taskId)
  assert.equal(view.task.status, 'succeeded')
  assert.equal(view.task.result.summary, '好')
  const expiredView = await fetch(a.base + '/api/node/v1/tasks/' + created.taskId, { headers: authorized(attemptToken) })
  assert.equal(expiredView.status, 403, '任务终止后回源凭据失效')
  const forwarded = b.traffic.filter(entry => entry.method === 'POST' && entry.url.includes('/api/node/v1/offers'))
  assert.equal(forwarded.length, 1)
  const wrapper = JSON.parse(forwarded[0].body)
  assert.equal(wrapper.offer.protocolVersion, 5)
  const seenNodes = normalizeSeenNodes(wrapper.seenNodes)
  assert.equal(seenNodes.kind, 'ids')
  for (const node of [a, b, c]) assert.equal(hasSeenNode(seenNodes, node.node.nodeId), true)
  assert.equal(wrapper.routeHistory, undefined)
  assert.equal((await b.node.listTasks()).length, 0)
  assert.equal(b.node.getTask(created.taskId), null)
  const restarted = new NodeService({ rootDir: b.node.rootDir, secretStore: b.secrets, logger: { info() {}, warn() {} } })
  await restarted.init()
  await restarted.reconnectPeers()
  assert.ok(restarted.listPeers().some(peer => peer.nodeId === c.node.nodeId && peer.online === true))
  await restarted.dispose()
})

test('传播过滤器阻止重复邀请，已覆盖节点不再收到邀请', async t => {
  const a = await startNode(t, 'hist-a', { acceptWorkflows: [], recordTraffic: true })
  const b = await startNode(t, 'hist-b', { acceptWorkflows: [], recordTraffic: true })
  const c = await startNode(t, 'hist-c', { acceptWorkflows: [], recordTraffic: true })
  const d = await startNode(t, 'hist-d', { acceptWorkflows: ['probe'], recordTraffic: true })
  await connectAll(t, a, b)
  await connectAll(t, b, c)
  await connectAll(t, c, d)
  await connectAll(t, a, d)
  const nodes = [a, b, c, d]
  const created = await a.node.createTask({ title: '环路防护', description: '验证传播过滤器', workflow: 'probe', mode: 'network', probeReply: '环路', selectionMs: 300 })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, d.node.nodeId)
  for (const node of nodes) {
    for (const entry of node.traffic) {
      if (entry.method !== 'POST' || !entry.url.includes('/api/node/v1/offers')) continue
      const parsed = JSON.parse(entry.body)
      const destination = Object.values(nodes).find(candidate => candidate.base === new URL(entry.url).origin)
      assert.ok(destination, '邀请目的地必须是已关联节点')
      assert.equal(hasSeenNode(normalizeSeenNodes(parsed.seenNodes), destination.node.nodeId), true, '发送前必须把直接收件节点加入传播过滤器')
      assert.notEqual(entry.url, a.base + '/api/node/v1/offers', '邀请不得回到源节点')
    }
  }
  const outgoing = node => node.traffic.filter(entry => entry.method === 'POST' && entry.url.includes('/api/node/v1/offers'))
  assert.equal(outgoing(a).length, 2)
  assert.equal(outgoing(b).length, 1)
  assert.equal(outgoing(c).length, 0)
  assert.equal(outgoing(d).length, 0)
  const bForward = JSON.parse(outgoing(b)[0].body)
  for (const node of nodes) assert.equal(hasSeenNode(normalizeSeenNodes(bForward.seenNodes), node.node.nodeId), true)
})

test('两个分支并发到达共同邻居时只处理一次', async t => {
  const a = await startNode(t, 'diamond-a', { acceptWorkflows: [], recordTraffic: true })
  const b = await startNode(t, 'diamond-b', { acceptWorkflows: [], recordTraffic: true })
  const c = await startNode(t, 'diamond-c', { acceptWorkflows: [], recordTraffic: true })
  const d = await startNode(t, 'diamond-d', { acceptWorkflows: ['probe'], recordTraffic: true })
  await connectAll(t, a, b)
  await connectAll(t, a, c)
  await connectAll(t, b, d)
  await connectAll(t, c, d)
  const created = await a.node.createTask({ title: '分支汇聚', description: '验证并发重复到达', workflow: 'probe', mode: 'network', probeReply: '汇聚', selectionMs: 300 })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, d.node.nodeId)
  const offersToD = [b, c].filter(node => node.traffic.some(entry => entry.url === d.base + '/api/node/v1/offers'))
  assert.equal(offersToD.length, 2, '并发分支仍各自发送一次，随消息携带的过滤器无法预知另一分支')
  assert.equal(d.node.seenOffers.size, 1)
})

test('缺少出站凭据的目标不进入传播过滤器，其他分支仍可投递', async t => {
  const a = await startNode(t, 'missing-a', { acceptWorkflows: [], recordTraffic: true })
  const b = await startNode(t, 'missing-b', { acceptWorkflows: [] })
  const c = await startNode(t, 'missing-c', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, a, c)
  await connectAll(t, b, c)
  const credentialFor = a.node.getOutboundCredential.bind(a.node)
  a.node.getOutboundCredential = async nodeId => nodeId === c.node.nodeId ? undefined : credentialFor(nodeId)
  const created = await a.node.createTask({ title: '凭据缺口', description: '验证未声明目标可被其他分支补上', workflow: 'probe', mode: 'network', probeReply: '凭据', selectionMs: 300 })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  const sentToB = a.traffic.find(entry => entry.url === b.base + '/api/node/v1/offers')
  const seenNodes = normalizeSeenNodes(JSON.parse(sentToB.body).seenNodes)
  assert.equal(hasSeenNode(seenNodes, a.node.nodeId), true)
  assert.equal(hasSeenNode(seenNodes, b.node.nodeId), true)
  assert.equal(hasSeenNode(seenNodes, c.node.nodeId), false)
})

test('多个候选同时接受时源节点只授予一个', async t => {
  const a = await startNode(t, 'uniq-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'uniq-b', { acceptWorkflows: ['probe'] })
  const c = await startNode(t, 'uniq-c', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  await connectAll(t, a, c)
  const created = await a.node.createTask({ title: '唯一授予', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  const granted = task.attempt.grantedNodeId
  assert.ok([b.node.nodeId, c.node.nodeId].includes(granted))
  const remoteOnB = await exists(join(b.node.rootDir, 'remote', a.node.nodeId, created.taskId))
  const remoteOnC = await exists(join(c.node.rootDir, 'remote', a.node.nodeId, created.taskId))
  assert.equal(Number(remoteOnB) + Number(remoteOnC), 1)
})

test('执行节点下载输入并直连上传回显文件', async t => {
  const a = await startNode(t, 'echo-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'echo-b', { acceptWorkflows: [] })
  const c = await startNode(t, 'echo-c', { acceptWorkflows: ['file-echo'] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)
  const created = await a.node.createTask({
    title: '文件回显', description: '下载输入并回传', workflow: 'file-echo', mode: 'network',
    attachments: [{ name: 'hello.txt', mimeType: 'text/plain', data: Buffer.from('hello-file') }],
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, c.node.nodeId)
  assert.equal(task.result.summary, '已回传 1 个文件')
  assert.equal(task.result.artifacts.length, 1)
  assert.equal(task.result.artifacts[0].name, 'hello.txt')
  const output = task.files.find(file => file.role === 'output')
  assert.ok(output)
  const bytes = Buffer.from(await (await fetch(a.base + '/tasks/' + created.taskId + '/files/' + output.fileId)).arrayBuffer())
  assert.equal(bytes.toString(), 'hello-file')
  assert.equal(await exists(join(c.node.rootDir, 'remote', a.node.nodeId, created.taskId)), true)
})

test('获授节点返回失败后源任务失败且不自动生成新任务', async t => {
  const a = await startNode(t, 'fail-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'fail-b', { acceptWorkflows: ['fail'] })
  await connectAll(t, a, b)
  const before = (await a.node.listTasks()).length
  const created = await a.node.createTask({ title: '远端失败', description: '执行失败', workflow: 'fail', mode: 'network' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'EXECUTION_FAILED')
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.equal((await a.node.listTasks()).length, before + 1)
})

test('已过期邀请被节点直接丢弃且不继续转发', async t => {
  const a = await startNode(t, 'exp-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'exp-b', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  const peerCredential = await a.node.getOutboundCredential(b.node.nodeId)
  const response = await fetch(b.base + '/api/node/v1/offers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(peerCredential) },
    body: JSON.stringify({
      seenNodes: createSeenNodes([a.node.nodeId, b.node.nodeId]),
      offer: {
        protocolVersion: 5,
        offerId: randomUUID(),
        taskId: randomUUID(),
        attemptId: randomUUID(),
        source: { nodeId: a.node.nodeId, baseUrl: a.base, protocolVersion: 5 },
        title: '过期任务', description: '不应执行', workflow: 'probe', probeReply: '不应返回',
        sourceAssessment: { summary: 'test' }, files: [],
        createdAt: new Date(Date.now() - 5000).toISOString(),
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        offerToken: randomBytes(32).toString('base64url'),
      },
    }),
  })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.reason, 'EXPIRED')
  assert.equal(result.forwarded, false)
})

test('传播过滤器校验与邀请去重的直接检查', async t => {
  const a = await startNode(t, 'route-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'route-b', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  const peerCredential = await a.node.getOutboundCredential(b.node.nodeId)
  const postOffer = async wrapper => {
    const response = await fetch(b.base + '/api/node/v1/offers', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(peerCredential) }, body: JSON.stringify(wrapper) })
    return { status: response.status, body: await response.json() }
  }
  const offer = () => ({ protocolVersion: 5, offerId: randomUUID(), taskId: randomUUID(), attemptId: randomUUID(), source: { nodeId: a.node.nodeId, baseUrl: a.base, protocolVersion: 5 }, title: '重复', description: '去重', workflow: 'probe', probeReply: '好', sourceAssessment: { summary: 'test' }, files: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), offerToken: randomBytes(32).toString('base64url') })
  const missing = await postOffer({ offer: offer() })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error.code, 'OFFER_SEEN_INVALID')
  const invalidId = await postOffer({ seenNodes: { kind: 'ids', nodeIds: ['not-a-uuid'] }, offer: offer() })
  assert.equal(invalidId.status, 400)
  assert.equal(invalidId.body.error.code, 'OFFER_SEEN_INVALID')
  const tooMany = await postOffer({ seenNodes: { kind: 'ids', nodeIds: Array.from({ length: 33 }, randomUUID) }, offer: offer() })
  assert.equal(tooMany.status, 400)
  assert.equal(tooMany.body.error.code, 'OFFER_SEEN_INVALID')
  const badBloom = await postOffer({ seenNodes: { kind: 'bloom', version: 2, bits: 'A'.repeat(2731) }, offer: offer() })
  assert.equal(badBloom.status, 400)
  assert.equal(badBloom.body.error.code, 'OFFER_SEEN_INVALID')
  const duplicateOffer = { seenNodes: createSeenNodes([a.node.nodeId, b.node.nodeId]), offer: offer() }
  const first = await postOffer(duplicateOffer)
  assert.equal(first.status, 200)
  assert.equal(first.body.accepted, false)
  const second = await postOffer(duplicateOffer)
  assert.equal(second.status, 200)
  assert.equal(second.body.reason, 'DUPLICATE')
})

test('节点协议拒绝未关联请求，已关联节点的身份和邀请凭据可用', async t => {
  const a = await startNode(t, 'auth-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'auth-b', { acceptWorkflows: ['probe'] })
  assert.equal((await fetch(b.base + '/api/node/v1/identity')).status, 401)
  assert.equal((await fetch(b.base + '/api/node/v1/offers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  assert.equal((await fetch(b.base + '/api/node/v1/identity', { headers: authorized('wrong-' + 'z'.repeat(40)) })).status, 401)
  assert.equal(JSON.stringify(await a.node.peersView()).includes(a.linkToken), false)
  await a.node.addPeer(b.base, b.linkToken)
  const token = await a.node.getOutboundCredential(b.node.nodeId)
  assert.ok(token)
  const identity = await fetch(b.base + '/api/node/v1/identity', { headers: authorized(token) })
  assert.equal(identity.status, 200)
  const identityBody = await identity.json()
  assert.equal(identityBody.nodeId, b.node.nodeId)
  assert.equal(identityBody.protocolVersion, 5)
  const peersView = await a.node.peersView()
  assert.equal(peersView.find(peer => peer.nodeId === b.node.nodeId)?.credentialConfigured, true)
})

test('computeBroadcastTargets 只按地址与传播过滤器过滤', () => {
  const peerOnline = randomUUID()
  const peerOffline = randomUUID()
  const peerNoAddress = randomUUID()
  const peerSeen = randomUUID()
  const peers = [
    { nodeId: peerOnline, baseUrl: 'http://127.0.0.1:1', online: true },
    { nodeId: peerOffline, baseUrl: 'http://127.0.0.1:2', online: false },
    { nodeId: peerNoAddress, baseUrl: '', online: true },
    { nodeId: peerSeen, baseUrl: 'http://127.0.0.1:3', online: true },
  ]
  const filter = createSeenNodes([peerSeen])
  const targets = computeBroadcastTargets(peers, filter)
  assert.deepEqual(targets.map(peer => peer.nodeId), [peerOnline, peerOffline])
  assert.deepEqual(computeBroadcastTargets(peers, createSeenNodes([randomUUID()])).map(peer => peer.nodeId), [peerOnline, peerOffline, peerSeen])
  assert.deepEqual(computeBroadcastTargets([], filter), [])
  assert.deepEqual(computeBroadcastTargets(peers, null), [])
})

test('没有可发送邀请的节点时源任务立即失败', async t => {
  const a = await startNode(t, 'alone-a', { acceptWorkflows: [] })
  const started = Date.now()
  const created = await a.node.createTask({ title: '孤立任务', description: '没有关联节点', workflow: 'probe', mode: 'network', taskDeadlineMs: 60000 })
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.ok(Date.now() - started < 2000, '没有候选时应立即失败')
})

test('遴选窗口内到达的接受先排队，到点唯一授予且偏好已自检候选', async t => {
  const a = await startNode(t, 'prefer-a', { acceptWorkflows: [] })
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
  const created = await a.node.createTask({ title: '自检偏好', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 500 })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 10000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.equal(task.attempt.candidateSelfChecked, true)
  assert.equal(task.selfChecked, true)
})

test('遴选窗口无候选时到点后第一个接受立即获授，其后拒绝', async t => {
  const a = await startNode(t, 'late-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'late-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  const created = await a.node.createTask({ title: '晚到接受', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 150, taskDeadlineMs: 5000 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  await new Promise(resolve => setTimeout(resolve, 220))
  const first = await a.node.handleAccept(created.taskId, candidateAccept(attempt))
  assert.equal(first.ok, true)
  assert.equal(first.grant.attemptId, attempt.attemptId)
  assert.equal(first.grant.expiresAt, attempt.expiresAt)
  const second = await a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  assert.equal(second.error.code, 'ALREADY_GRANTED')
  assert.equal(second.error.status, 409)
  const third = await a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  assert.equal(third.error.code, 'ALREADY_GRANTED')
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('遴选窗口内排队的接受按到达顺序授予最早者', async t => {
  const a = await startNode(t, 'first-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'first-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  const created = await a.node.createTask({ title: '顺序授予', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 300, taskDeadlineMs: 5000 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  const first = a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  await new Promise(resolve => setTimeout(resolve, 20))
  const second = a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  const [firstOutcome, secondOutcome] = await Promise.all([first, second])
  assert.equal(firstOutcome.result?.ok, true)
  assert.equal(secondOutcome.error.code, 'ALREADY_GRANTED')
  assert.equal(secondOutcome.error.status, 409)
})

test('到期前排队的接受在截止时统一废弃且任务失败', async t => {
  const a = await startNode(t, 'expire-q-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'expire-q-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  const created = await a.node.createTask({ title: '排队到期', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 5000, taskDeadlineMs: 400 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  assert.equal(attempt.selectionDeadline, attempt.expiresAt)
  const pending = a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  const outcome = await pending
  assert.equal(outcome.error.code, 'OFFER_EXPIRED')
  assert.equal(outcome.error.status, 409)
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('没有候选接受时任务在截止时间失败', async t => {
  const a = await startNode(t, 'nocab-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'nocab-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  const created = await a.node.createTask({ title: '无人接单', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 120, taskDeadlineMs: 500 })
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal(failed.attempt.grantedNodeId, null)
  assert.equal(a.node.pendingAccepts.size, 0)
})

test('selectionMs 默认 30 秒，可被节点配置和任务输入覆盖', async t => {
  assert.equal(DEFAULT_CONFIG.selectionMs, 30000)
  assert.equal(DEFAULT_CONFIG.offerTtlMs, undefined)
  assert.equal(DEFAULT_CONFIG.maxHops, undefined)
  assert.equal(DEFAULT_CONFIG.acceptDecisionMs, undefined)
  const plain = new NodeService({ rootDir: 'unused-timing-root' })
  assert.equal(plain.acceptDecisionMs, undefined)
  assert.equal(new NodeService({ rootDir: 'unused-timing-root', acceptDecisionMs: 100 }).acceptDecisionMs, undefined)
  const a = await startNode(t, 'cfg-a', { acceptWorkflows: [] })
  const fromConfig = await a.node.createTask({ title: '节点配置', description: '探测', workflow: 'probe', mode: 'network' })
  assert.equal(a.node.getTask(fromConfig.taskId).selectionMs, 40)
  const fromInput = await a.node.createTask({ title: '任务输入', description: '探测', workflow: 'probe', mode: 'network', selectionMs: 0 })
  assert.equal(a.node.getTask(fromInput.taskId).selectionMs, 0)
  const negative = await a.node.createTask({ title: '负值回退', description: '探测', workflow: 'probe', mode: 'network', selectionMs: -5 })
  assert.equal(a.node.getTask(negative.taskId).selectionMs, 40)
})

test('候选 accept 请求超时跟随 offer 剩余有效期', async () => {
  const candidate = new NodeService({ rootDir: 'unused-timing-root' })
  candidate.nodeId = randomUUID()
  candidate.configData = { publicBaseUrl: '' }
  let capturedTimeout = null
  candidate.postJson = async (url, payload, timeoutMs) => { capturedTimeout = timeoutMs; return { grant: null } }
  const accepted = await candidate.acceptFromSource({ taskId: randomUUID(), offerId: randomUUID(), attemptId: randomUUID(), source: { nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:1' }, expiresAt: new Date(Date.now() + 180000).toISOString(), offerToken: 'x'.repeat(40) })
  assert.equal(accepted, false)
  assert.ok(capturedTimeout >= 180000 && capturedTimeout <= 190000, 'timeout=' + capturedTimeout)
})

test('节点关闭取消待决任务接受', async t => {
  const a = await startNode(t, 'dispose-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'dispose-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  const created = await a.node.createTask({ title: '关闭取消', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 5000, taskDeadlineMs: 60000 })
  const attempt = await waitUntilAttempt(a.node, created.taskId)
  const pending = a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  await a.node.dispose()
  const outcome = await pending
  assert.equal(outcome.error.code, 'NODE_SERVICE_DISPOSED')
  assert.equal(outcome.error.status, 503)
})

test('邀请、授予与凭据都在任务截止时间失效', async t => {
  const a = await startNode(t, 'same-a', { acceptWorkflows: [], recordTraffic: true })
  const b = await startNode(t, 'same-b', { acceptWorkflows: ['probe'] })
  await connectAll(t, a, b)
  let attemptToken = ''
  b.node.executeRemoteTask = async (offer, grant) => { attemptToken = grant.attemptToken; await new Promise(() => {}) }
  const created = await a.node.createTask({ title: '截止凭据', description: '探测', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 100, taskDeadlineMs: 800 })
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'EXECUTION_TIMEOUT')
  const attempt = failed.attempt
  assert.equal(attempt.grantedNodeId, b.node.nodeId)
  assert.equal(attempt.expiresAt, failed.expiresAt)
  const dispatch = a.traffic.find(entry => entry.method === 'POST' && entry.url.includes('/api/node/v1/offers'))
  const wireOffer = JSON.parse(dispatch.body).offer
  assert.equal(wireOffer.expiresAt, attempt.expiresAt)
  const acceptResponse = await fetch(a.base + '/api/node/v1/tasks/' + created.taskId + '/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(wireOffer.offerToken) },
    body: JSON.stringify({ offerId: wireOffer.offerId, attemptId: wireOffer.attemptId, nodeId: b.node.nodeId, baseUrl: b.base, peerToken: randomBytes(32).toString('base64url') }),
  })
  assert.equal(acceptResponse.status, 403)
  assert.equal((await acceptResponse.json()).error.code, 'OFFER_CREDENTIAL_EXPIRED')
  const viewResponse = await fetch(a.base + '/api/node/v1/tasks/' + created.taskId, { headers: authorized(attemptToken) })
  assert.equal(viewResponse.status, 403)
  assert.equal((await viewResponse.json()).error.code, 'ATTEMPT_CREDENTIAL_EXPIRED')
  const acceptResult = await a.node.handleAccept(created.taskId, candidateAccept(attempt)).then(result => ({ result }), error => ({ error }))
  assert.equal(acceptResult.error.code, 'OFFER_EXPIRED')
  assert.equal(acceptResult.error.status, 409)
})

test('verdict=local 但源节点连接失败时不广播转发', async t => {
  const a = await startNode(t, 'src-unreach-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'src-unreach-b', { acceptWorkflows: [] })
  const c = await startNode(t, 'src-unreach-c', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  await connectAll(t, b, c)
  let bExecuted = false
  b.node.workRunner = async () => { bExecuted = true; return { summary: '不应执行' } }
  b.node.fitAssessor = async () => ({ verdict: 'local' })
  const originalFetchB = b.node.fetchImpl
  b.node.fetchImpl = async (url, init) => {
    if (String(url).includes('/accept')) throw new TypeError('fetch failed')
    return originalFetchB.call(globalThis, url, init)
  }
  let cExecuted = false
  c.node.workRunner = async () => { cExecuted = true; return { summary: '不应执行' } }
  const created = await a.node.createTask({ title: '本地判定源不可达', description: '验证不广播', workflow: 'work', mode: 'network', selectionMs: 50, taskDeadlineMs: 1200 })
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 6000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'NO_CANDIDATE_CONNECTED')
  assert.equal(bExecuted, false)
  assert.equal(cExecuted, false)
  assert.equal((await c.node.listTasks()).length, 0)
})
test('work 任务在远端节点下载输入文件后才执行 worker 并附上文件清单', async t => {
  const a = await startNode(t, 'workin-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'workin-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  let received = null
  b.node.fitAssessor = async () => ({ verdict: 'local' })
  b.node.workRunner = async work => { received = work; return { summary: '远端完成', artifacts: [] } }
  const created = await a.node.createTask({
    title: '带附件的通用任务', description: '读取输入文件并总结', workflow: 'work', mode: 'network',
    attachments: [
      { name: 'notes.txt', mimeType: 'text/plain', data: Buffer.from('第一份输入') },
      { name: 'payload.bin', data: Buffer.from([1, 2, 3, 4]) },
    ],
  })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.attempt.grantedNodeId, b.node.nodeId)
  assert.ok(received, 'worker 必须收到 work 输入')
  assert.equal(received.inputs.length, 2)
  const notes = received.inputs.find(item => item.name === 'notes.txt')
  assert.ok(notes)
  assert.equal(notes.mediaType, 'text/plain')
  assert.equal(notes.size, Buffer.byteLength('第一份输入'))
  const remoteInputDir = join(b.node.rootDir, 'remote', a.node.nodeId, created.taskId, 'input')
  assert.equal(notes.path, join(remoteInputDir, notes.fileId + '.txt'))
  assert.equal(await exists(join(remoteInputDir, notes.fileId + '.txt')), true)
  assert.equal((await readFile(notes.path)).toString(), '第一份输入')
  const payload = received.inputs.find(item => item.name === 'payload.bin')
  assert.ok(payload)
  assert.equal(payload.mediaType, 'application/octet-stream')
  assert.deepEqual([...await readFile(payload.path)], [1, 2, 3, 4])
  const receivedView = b.node.getTask(created.taskId)
  assert.equal(receivedView.files.filter(file => file.role === 'input').length, 2)
})

test('本机 work 任务输入清单指向任务输入目录内文件', async t => {
  const a = await startNode(t, 'worklocal-a', { acceptWorkflows: [] })
  let received = null
  a.node.workRunner = async work => { received = work; return { summary: '本机完成', artifacts: [] } }
  const created = await a.node.createTask({ title: '本机附件任务', description: '读取附件', attachments: [{ name: 'a.md', mimeType: 'text/markdown', data: Buffer.from('# hi') }] })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.equal(received.inputs.length, 1)
  assert.equal(received.inputs[0].name, 'a.md')
  assert.equal(received.inputs[0].size, 4)
  assert.ok(received.inputs[0].path.endsWith(join('input', received.inputs[0].fileId + '.md')))
  assert.equal((await readFile(received.inputs[0].path)).toString(), '# hi')
})

test('无附件 work 任务不受输入下载影响，清单为空', async t => {
  const a = await startNode(t, 'workplain-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'workplain-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  let received = null
  b.node.fitAssessor = async () => ({ verdict: 'local' })
  b.node.workRunner = async work => { received = work; return { summary: '远端完成', artifacts: [] } }
  const created = await a.node.createTask({ title: '普通远端任务', description: '没有附件', workflow: 'work', mode: 'network' })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'succeeded', JSON.stringify(task.error))
  assert.deepEqual(received.inputs, [])
  const remoteView = b.node.getTask(created.taskId)
  assert.deepEqual(remoteView.files, [])
})

test('远端输入下载失败时 work 任务失败且 worker 不执行', async t => {
  const a = await startNode(t, 'workdlfail-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'workdlfail-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  let ran = false
  b.node.fitAssessor = async () => ({ verdict: 'local' })
  b.node.workRunner = async () => { ran = true; return { summary: '不应执行' } }
  const originalFetchB = b.node.fetchImpl
  b.node.fetchImpl = async (url, init) => {
    const text = String(url)
    if ((!init || (init.method || 'GET') === 'GET') && text.includes('/api/node/v1/tasks/') && text.includes('/files/')) return new Response('boom', { status: 500 })
    return originalFetchB(url, init)
  }
  const created = await a.node.createTask({ title: '输入下载失败', description: '远端取不到输入', workflow: 'work', mode: 'network', attachments: [{ name: 'x.txt', mimeType: 'text/plain', data: Buffer.from('abc') }] })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'INPUT_DOWNLOAD_FAILED')
  assert.equal(ran, false, '缺文件时不得执行 worker')
})

test('远端输入内容被篡改时按校验失败终止且不执行 worker', async t => {
  const a = await startNode(t, 'worktamper-a', { acceptWorkflows: [] })
  const b = await startNode(t, 'worktamper-b', { acceptWorkflows: [] })
  await connectAll(t, a, b)
  let ran = false
  b.node.fitAssessor = async () => ({ verdict: 'local' })
  b.node.workRunner = async () => { ran = true; return { summary: '不应执行' } }
  const originalFetchB = b.node.fetchImpl
  b.node.fetchImpl = async (url, init) => {
    const text = String(url)
    if ((!init || (init.method || 'GET') === 'GET') && text.includes('/api/node/v1/tasks/') && text.includes('/files/')) return new Response('tampered-bytes', { status: 200 })
    return originalFetchB(url, init)
  }
  const created = await a.node.createTask({ title: '输入被篡改', description: '校验必须失败', workflow: 'work', mode: 'network', attachments: [{ name: 'x.txt', mimeType: 'text/plain', data: Buffer.from('abc') }] })
  const task = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(task.status, 'failed')
  assert.equal(task.error.code, 'INPUT_HASH_MISMATCH')
  assert.equal(ran, false)
  const remoteDir = join(b.node.rootDir, 'remote', a.node.nodeId, created.taskId, 'input')
  assert.equal(await exists(remoteDir), true)
})
