import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { dispatchRpc } from '../index.js'
import { normalizeBlockEntries, normalizeBlockTarget, normalizeIp } from '../lib/peer-policy.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

function authorized(token) { return { authorization: 'Bearer ' + token } }

async function startNode(t, name, { acceptWorkflows = [] } = {}) {
  const temp = await mkdtemp(join(tmpdir(), `dsh-node-block-${name}-`))
  const secrets = memorySecrets()
  const linkToken = randomBytes(32).toString('base64url')
  await secrets.set(LINK_TOKEN_REF, linkToken)
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs: 30, taskDeadlineMs: 60000, acceptWorkflows },
    logger: { info() {}, warn() {} },
    secretStore: secrets,
  })
  await node.init()
  const router = new NodeRequestRouter({ nodeService: node, canAccessHuman: async () => true, logger: { info() {}, warn() {} } })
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

test('normalizeIp 归一 IPv4/IPv6 并拒绝非法输入', () => {
  assert.equal(normalizeIp('127.0.0.1'), '127.0.0.1')
  assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1')
  assert.equal(normalizeIp('::FFFF:192.168.1.1'), '192.168.1.1')
  assert.equal(normalizeIp('::ffff:7f00:1'), '127.0.0.1')
  assert.equal(normalizeIp('0:0:0:0:0:ffff:7f00:1'), '127.0.0.1')
  assert.equal(normalizeIp('[::ffff:c0a8:1]'), '192.168.0.1')
  assert.equal(normalizeIp('[::1]'), '::1')
  assert.equal(normalizeIp('0:0:0:0:0:0:0:1'), '::1')
  assert.equal(normalizeIp('2001:0DB8:0000:0000:0000:ff00:0042:8329'), '2001:db8::ff00:42:8329')
  assert.equal(normalizeIp('FE80::0000:1'), 'fe80::1')
  assert.equal(normalizeIp('[fe80::1%13]'), 'fe80::1')
  assert.equal(normalizeIp('fe80::1%13'), 'fe80::1')
  assert.equal(normalizeIp('127.0.0.1/24'), null)
  assert.equal(normalizeIp('2001:db8::/32'), null)
  assert.equal(normalizeIp('example.com'), null)
  assert.equal(normalizeIp('127.0.0.1:8080'), null)
  assert.equal(normalizeIp('[::1]:8080'), null)
  assert.equal(normalizeIp('127.0.0.256'), null)
  assert.equal(normalizeIp(''), null)
  assert.equal(normalizeIp(null), null)
  assert.equal(normalizeIp('::'), '::')
})

test('normalizeBlockTarget 与 normalizeBlockEntries 归一屏蔽对象', () => {
  assert.deepEqual(normalizeBlockTarget({ kind: 'ip', value: '::ffff:10.0.0.1' }), { kind: 'ip', value: '10.0.0.1' })
  const upper = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE'.toUpperCase()
  assert.deepEqual(normalizeBlockTarget({ kind: 'nodeId', value: upper }), { kind: 'nodeId', value: upper.toLowerCase() })
  assert.equal(normalizeBlockTarget({ kind: 'cidr', value: '10.0.0.0/8' }), null)
  assert.equal(normalizeBlockTarget({ kind: 'ip', value: 'example.com' }), null)
  assert.equal(normalizeBlockTarget({ kind: 'nodeId', value: 'not-a-uuid' }), null)
  assert.equal(normalizeBlockTarget(null), null)
  const peerId = randomUUID()
  const normalized = normalizeBlockEntries({ schemaVersion: 1, entries: [
    { kind: 'ip', value: '8.8.8.8', createdAt: '2026-01-01T00:00:00.000Z' },
    { kind: 'ip', value: '8.8.8.8', createdAt: '2026-01-02T00:00:00.000Z' },
    { kind: 'ip', value: 'not-an-ip' },
    { kind: 'nodeId', value: peerId.toUpperCase(), createdAt: '2026-01-03T00:00:00.000Z' },
    { kind: 'nodeId', value: peerId, createdAt: '2026-01-04T00:00:00.000Z' },
  ] })
  assert.equal(normalized.schemaVersion, 1)
  assert.deepEqual(normalized.entries.map(entry => entry.kind + ':' + entry.value), ['ip:8.8.8.8', 'nodeId:' + peerId])
  assert.equal(normalized.entries[0].createdAt, '2026-01-01T00:00:00.000Z')
})

test('屏蔽条目增删查、错误码与重启持久化且不影响关联凭据', async t => {
  const a = await startNode(t, 'lifecycle')
  const peerId = randomUUID()
  const peerToken = randomBytes(32).toString('base64url')
  await a.node.upsertPeer({ nodeId: peerId, baseUrl: 'http://127.0.0.1:9', source: 'manual', online: false })
  await a.node.setOutboundCredential(peerId, peerToken)
  assert.deepEqual(a.node.listBlocks().blocks, [])
  const added = await a.node.addBlock({ kind: 'ip', value: '::ffff:127.0.0.1' })
  assert.equal(added.block.value, '127.0.0.1')
  assert.equal(added.block.kind, 'ip')
  assert.equal(added.blocks.length, 1)
  assert.equal(a.node.isIpBlocked('::ffff:127.0.0.1'), true)
  assert.equal(a.node.isIpBlocked('127.0.0.1'), true)
  assert.equal(a.node.isIpBlocked('8.8.8.8'), false)
  await assert.rejects(() => a.node.addBlock({ kind: 'ip', value: '127.0.0.1' }), error => error.code === 'BLOCK_ALREADY_EXISTS' && error.status === 409)
  await assert.rejects(() => a.node.addBlock({ kind: 'nodeId', value: a.node.nodeId }), error => error.code === 'BLOCK_SELF' && error.status === 400)
  await assert.rejects(() => a.node.addBlock({ kind: 'ip', value: '10.0.0.0/8' }), error => error.status === 400)
  await assert.rejects(() => a.node.addBlock({ kind: 'domain', value: 'example.com' }), error => error.status === 400)
  const nodeIdBlock = await a.node.addBlock({ kind: 'nodeId', value: randomUUID().toUpperCase() })
  assert.equal(nodeIdBlock.block.value, nodeIdBlock.block.value.toLowerCase())
  assert.equal(a.node.isNodeIdBlocked(nodeIdBlock.block.value.toUpperCase()), true)
  await assert.rejects(() => a.node.removeBlock({ kind: 'ip', value: '8.8.8.8' }), error => error.code === 'BLOCK_NOT_FOUND' && error.status === 404)
  const blocksFile = join(a.node.rootDir, 'blocks.json')
  const saved = JSON.parse(await readFile(blocksFile, 'utf8'))
  assert.equal(saved.schemaVersion, 1)
  assert.equal(saved.entries.length, 2)
  const blocksText = await readFile(blocksFile, 'utf8')
  assert.equal(blocksText.includes(peerToken), false)
  assert.equal(blocksText.includes(a.linkToken), false)
  const removed = await a.node.removeBlock({ kind: 'ip', value: '127.0.0.1' })
  assert.equal(removed.ok, true)
  assert.equal(removed.blocks.length, 1)
  assert.equal(a.node.isIpBlocked('127.0.0.1'), false)
  const restarted = new NodeService({ rootDir: a.node.rootDir, secretStore: a.secrets, logger: { info() {}, warn() {} } })
  await restarted.init()
  assert.equal(restarted.listBlocks().blocks.length, 1)
  assert.equal(restarted.listBlocks().blocks[0].kind, 'nodeId')
  assert.equal(restarted.listBlocks().blocks[0].value, nodeIdBlock.block.value)
  assert.equal(restarted.listPeers().some(peer => peer.nodeId === peerId), true)
  assert.equal(await restarted.getOutboundCredential(peerId), peerToken)
  await restarted.dispose()
})

test('nodeBlocks 与 nodePeers.discover RPC 契约', async t => {
  const a = await startNode(t, 'rpc')
  const listed = await dispatchRpc('nodeBlocks.list', {}, { nodeService: a.node })
  assert.deepEqual(listed.blocks, [])
  const added = await dispatchRpc('nodeBlocks.add', { kind: 'ip', value: '10.1.2.3' }, { nodeService: a.node })
  assert.equal(added.block.value, '10.1.2.3')
  assert.equal(added.blocks.length, 1)
  const removed = await dispatchRpc('nodeBlocks.remove', { kind: 'ip', value: '10.1.2.3' }, { nodeService: a.node })
  assert.equal(removed.ok, true)
  assert.deepEqual(removed.blocks, [])
  await assert.rejects(() => dispatchRpc('nodeBlocks.add', { kind: 'ip', value: 'bad' }, { nodeService: a.node }), error => error.status === 400)
  await assert.rejects(() => dispatchRpc('nodeBlocks.remove', { kind: 'ip', value: '10.1.2.3' }, { nodeService: a.node }), error => error.code === 'BLOCK_NOT_FOUND')
  await assert.rejects(() => dispatchRpc('nodePeers.discover', { nodeId: randomUUID() }, { nodeService: a.node }), error => error.code === 'PEER_NOT_FOUND')
  const peers = await dispatchRpc('nodePeers.list', {}, { nodeService: a.node })
  assert.deepEqual(peers.peers, [])
})

test('按节点 ID 屏蔽只拦截入站节点协议，出站测试与发现不受影响', async t => {
  const a = await startNode(t, 'nodeid-a')
  const b = await startNode(t, 'nodeid-b')
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const bTokenForA = await b.node.getOutboundCredential(a.node.nodeId)
  assert.ok(bTokenForA)
  assert.equal((await fetch(a.base + '/api/node/v1/identity', { headers: authorized(bTokenForA) })).status, 200)
  await a.node.addBlock({ kind: 'nodeId', value: b.node.nodeId })
  const blockedIdentity = await fetch(a.base + '/api/node/v1/identity', { headers: authorized(bTokenForA) })
  assert.equal(blockedIdentity.status, 403)
  const blockedBody = await blockedIdentity.json()
  assert.equal(blockedBody.ok, false)
  assert.equal(blockedBody.error.code, 'NODE_BLOCKED')
  assert.equal(blockedBody.error.message, '当前来源已被本节点屏蔽。')
  const forgedForeign = await fetch(a.base + '/api/node/v1/identity', { headers: { ...authorized(bTokenForA), 'x-node-id': randomUUID() } })
  assert.equal(forgedForeign.status, 403)
  const forgedSelf = await fetch(a.base + '/api/node/v1/identity', { headers: { ...authorized(bTokenForA), 'x-node-id': a.node.nodeId } })
  assert.equal(forgedSelf.status, 403)
  const blockedDiscovery = await fetch(a.base + '/api/node/v1/discovery', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(bTokenForA) },
    body: JSON.stringify({ protocolVersion: 4, discovery: { nodeId: b.node.nodeId, protocolVersion: 4, name: 'b', workflows: [] } }),
  })
  assert.equal(blockedDiscovery.status, 403)
  assert.equal((await blockedDiscovery.json()).error.code, 'NODE_BLOCKED')
  const blockedOffers = await fetch(a.base + '/api/node/v1/offers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(bTokenForA) },
    body: JSON.stringify({ routeHistory: [b.node.nodeId], offer: {} }),
  })
  assert.equal(blockedOffers.status, 403)
  await assert.rejects(() => b.node.addPeer(a.base, a.linkToken), error => error.code === 'NODE_BLOCKED')
  assert.equal(b.node.listPeers().filter(peer => peer.nodeId === a.node.nodeId).length, 1)
  assert.ok(a.node.listPeers().some(peer => peer.nodeId === b.node.nodeId))
  assert.ok(await b.node.getOutboundCredential(a.node.nodeId))
  assert.equal((await a.node.testPeer(b.node.nodeId)).online, true)
  const discovered = await dispatchRpc('nodePeers.discover', { nodeId: b.node.nodeId }, { nodeService: a.node })
  assert.equal(discovered.peer.discovery.nodeId, b.node.nodeId)
  await a.node.removeBlock({ kind: 'nodeId', value: b.node.nodeId })
  assert.equal((await fetch(a.base + '/api/node/v1/identity', { headers: authorized(bTokenForA) })).status, 200)
  const rejoin = await b.node.addPeer(a.base, a.linkToken)
  assert.equal(rejoin.nodeId, a.node.nodeId)
})

test('屏蔽后带有效 attempt 凭据的任务访问被拦截，解除后恢复', async t => {
  const a = await startNode(t, 'task-a')
  const b = await startNode(t, 'task-b', { acceptWorkflows: ['probe'] })
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  let attemptToken = ''
  let release
  const gate = new Promise(resolve => { release = resolve })
  const originalExecute = b.node.executeRemoteTask.bind(b.node)
  b.node.executeRemoteTask = async (offer, grant) => {
    attemptToken = grant.attemptToken
    await gate
    return originalExecute(offer, grant)
  }
  const created = await a.node.createTask({ title: '屏蔽验证', description: '验证任务访问屏蔽', workflow: 'probe', mode: 'network', probeReply: '好', selectionMs: 5000, taskDeadlineMs: 60000 })
  for (let index = 0; index < 400 && !attemptToken; index++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(attemptToken)
  await a.node.addBlock({ kind: 'nodeId', value: b.node.nodeId })
  const taskUrl = a.base + '/api/node/v1/tasks/' + created.taskId
  const blockedView = await fetch(taskUrl, { headers: authorized(attemptToken) })
  assert.equal(blockedView.status, 403)
  assert.equal((await blockedView.json()).error.code, 'NODE_BLOCKED')
  const blockedResult = await fetch(taskUrl + '/result', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(attemptToken) },
    body: JSON.stringify({ status: 'succeeded', summary: '不应成功', artifacts: [] }),
  })
  assert.equal(blockedResult.status, 403)
  assert.equal((await blockedResult.json()).error.code, 'NODE_BLOCKED')
  await a.node.removeBlock({ kind: 'nodeId', value: b.node.nodeId })
  assert.equal((await fetch(taskUrl, { headers: authorized(attemptToken) })).status, 200)
  release()
  const done = await a.node.waitForTask(created.taskId, { timeoutMs: 8000 })
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
})

test('accept 与 reject 在节点 ID 屏蔽后返回 NODE_BLOCKED，解除后恢复', async t => {
  const a = await startNode(t, 'ar-a')
  const b = await startNode(t, 'ar-b')
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  let capturedOffer = null
  const originalFetch = a.node.fetchImpl
  a.node.fetchImpl = async (url, init) => {
    if (String(url).includes('/api/node/v1/offers') && typeof init?.body === 'string') {
      try { capturedOffer = JSON.parse(init.body).offer } catch {}
    }
    return originalFetch(url, init)
  }
  const created = await a.node.createTask({ title: 'accept屏蔽', description: '验证 accept 与 reject 拦截', workflow: 'probe', mode: 'network', selectionMs: 50, taskDeadlineMs: 60000 })
  for (let index = 0; index < 400 && !capturedOffer; index++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(capturedOffer)
  await a.node.addBlock({ kind: 'nodeId', value: b.node.nodeId })
  const taskUrl = a.base + '/api/node/v1/tasks/' + created.taskId
  const acceptBody = { offerId: capturedOffer.offerId, attemptId: capturedOffer.attemptId, nodeId: b.node.nodeId, baseUrl: b.base, peerToken: randomBytes(32).toString('base64url') }
  const blockedAccept = await fetch(taskUrl + '/accept', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(capturedOffer.offerToken) }, body: JSON.stringify(acceptBody) })
  assert.equal(blockedAccept.status, 403)
  assert.equal((await blockedAccept.json()).error.code, 'NODE_BLOCKED')
  const blockedReject = await fetch(taskUrl + '/reject', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(capturedOffer.offerToken) }, body: JSON.stringify({ offerId: capturedOffer.offerId, attemptId: capturedOffer.attemptId, nodeId: b.node.nodeId }) })
  assert.equal(blockedReject.status, 403)
  assert.equal((await blockedReject.json()).error.code, 'NODE_BLOCKED')
  await a.node.removeBlock({ kind: 'nodeId', value: b.node.nodeId })
  const openAccept = await fetch(taskUrl + '/accept', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(capturedOffer.offerToken) }, body: JSON.stringify(acceptBody) })
  assert.equal(openAccept.status, 200)
  const granted = await openAccept.json()
  assert.equal(granted.grant.attemptId, capturedOffer.attemptId)
})

test('IP 屏蔽拦截全部入站节点协议且不能伪造头绕过', async t => {
  const a = await startNode(t, 'ip-a')
  const b = await startNode(t, 'ip-b')
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const bTokenForA = await b.node.getOutboundCredential(a.node.nodeId)
  await a.node.addBlock({ kind: 'ip', value: '::ffff:127.0.0.1' })
  const attempts = [
    fetch(a.base + '/api/node/v1/identity', { headers: authorized(bTokenForA) }),
    fetch(a.base + '/api/node/v1/identity', { headers: { ...authorized(bTokenForA), 'x-forwarded-for': '8.8.8.8', forwarded: 'for=1.1.1.1', 'x-real-ip': '9.9.9.9' } }),
    fetch(a.base + '/api/node/v1/discovery', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(bTokenForA) }, body: '{}' }),
    fetch(a.base + '/api/node/v1/offers', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(bTokenForA) }, body: '{}' }),
    fetch(a.base + '/api/node/v1/peers/join', { method: 'POST', headers: { 'content-type': 'application/json', ...authorized(b.linkToken) }, body: '{}' }),
  ]
  for (const request of attempts) {
    const response = await request
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.equal(body.error.code, 'NODE_BLOCKED')
  }
  const human = await fetch(a.base + '/api/node-tasks')
  assert.equal(human.status, 200)
  assert.equal((await human.json()).ok, true)
  assert.equal((await a.node.testPeer(b.node.nodeId)).online, true)
  const blocksText = await readFile(join(a.node.rootDir, 'blocks.json'), 'utf8')
  assert.equal(blocksText.includes(bTokenForA), false)
  assert.equal(blocksText.includes(a.linkToken), false)
  await a.node.removeBlock({ kind: 'ip', value: '127.0.0.1' })
  assert.equal((await fetch(a.base + '/api/node/v1/identity', { headers: authorized(bTokenForA) })).status, 200)
})
