import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeConfiguration } from '../lib/node-configuration.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { dispatchRpc } from '../index.js'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

async function waitUntil(read, { timeoutMs = 4000, intervalMs = 15 } = {}) {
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

async function startNode(t, name, { acceptWorkflows = [] } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-node-link-' + name + '-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const traffic = []
  const fetchImpl = async (url, init = {}) => {
    const entry = {
      url: String(url), method: init.method || 'GET',
      authorization: String(init.headers?.authorization ?? init.headers?.Authorization ?? ''),
      body: typeof init.body === 'string' ? init.body : null,
      response: null, status: null,
    }
    traffic.push(entry)
    const response = await fetch(url, init)
    entry.status = response.status
    if (String(url).includes('/api/node/v1/tasks/') && (String(url).endsWith('/accept') || String(url).endsWith('/result')) || String(url).endsWith('/peers/join')) {
      try { entry.response = await response.clone().json() } catch {}
    }
    return response
  }
  const logger = { info() {}, warn() {} }
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 3, acceptWorkflows },
    logger, secretStore: secrets, fetchImpl,
  })
  await node.init()
  const config = new NodeConfiguration({ rootDir: node.rootDir, nodeId: node.nodeId, secretStore: secrets, logger })
  await config.init()
  const accessToken = await config.getAccessToken()
  const linkToken = await config.getLinkToken()
  const router = new NodeRequestRouter({
    nodeService: node,
    canAccessHuman: async req => {
      const header = String(req.headers.authorization || '')
      return header === 'Bearer ' + accessToken
    },
    logger,
  })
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
  const base = 'http://127.0.0.1:' + server.address().port
  await node.setPublicBaseUrl(base)
  t.after(() => new Promise(resolve => server.close(resolve)))
  t.after(() => node.dispose())
  return { node, config, server, base, temp, secrets, traffic, accessToken, linkToken }
}

async function readJsonFile(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

test('TC-1 节点互联口令独立存储和轮换，人工口令不能访问节点协议', async t => {
  const a = await startNode(t, 'tc1')
  const linkToken = await a.config.getLinkToken()
  const accessToken = await a.config.getAccessToken()
  assert.ok(linkToken.length >= 40)
  assert.notEqual(linkToken, accessToken)

  const view = await a.config.nodeView()
  assert.equal(view.linkTokenConfigured, true)
  assert.equal(JSON.stringify(view).includes(linkToken), false)
  assert.equal(JSON.stringify(view).includes(accessToken), false)
  const configText = await readFile(join(a.config.rootDir, 'configuration.json'), 'utf8')
  assert.equal(configText.includes(linkToken), false)
  assert.equal(configText.includes(accessToken), false)

  const identity = a.base + '/api/node/v1/identity'
  assert.equal((await fetch(identity)).status, 401)
  assert.equal((await fetch(identity, { headers: authorized(accessToken) })).status, 401)
  assert.equal((await fetch(a.base + '/api/node-tasks', { headers: authorized(linkToken) })).status, 401)
  assert.equal((await fetch(a.base + '/api/node-tasks', { headers: authorized(accessToken) })).status, 200)

  const rotated = await a.config.rotateLinkToken()
  assert.notEqual(rotated.token, linkToken)
  assert.equal(await a.config.getLinkToken(), rotated.token)

  const b = await startNode(t, 'tc1b')
  await assert.rejects(() => b.node.addPeer(a.base, linkToken), error => error.code === 'PEER_AUTH_FAILED')
  assert.equal(b.node.listPeers().length, 0)
  assert.equal(a.node.listPeers().some(peer => peer.nodeId === b.node.nodeId), false)
  await b.node.addPeer(a.base, rotated.token)
  assert.ok(b.node.listPeers().some(peer => peer.nodeId === a.node.nodeId))
})

test('TC-2 单向输入正确口令后双方保存并重连，错误口令和非法目标不留关联', async t => {
  const a = await startNode(t, 'tc2a')
  const b = await startNode(t, 'tc2b', { acceptWorkflows: ['probe'] })
  await a.node.addPeer(b.base, b.linkToken)
  assert.ok(a.node.listPeers().some(peer => peer.nodeId === b.node.nodeId))
  assert.ok(b.node.listPeers().some(peer => peer.nodeId === a.node.nodeId))
  assert.equal((await a.node.testPeer(b.node.nodeId)).online, true)
  assert.equal((await b.node.testPeer(a.node.nodeId)).online, true)

  const created = await a.node.createTask({
    title: '单向关联后的探测', description: '验证双方保存的关联可以直接分派任务', workflow: 'probe', mode: 'network', probeReply: '关联成功',
    offerTtlMs: 3000, taskDeadlineMs: 6000, maxHops: 1,
  })
  const done = await a.node.waitForTask(created.taskId, { timeoutMs: 7000 })
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))

  const c = await startNode(t, 'tc2c')
  await assert.rejects(() => c.node.addPeer(b.base, 'wrong-' + 'x'.repeat(40)), error => error.code === 'PEER_AUTH_FAILED')
  assert.equal(c.node.listPeers().length, 0)
  assert.equal(b.node.listPeers().some(peer => peer.nodeId === c.node.nodeId), false)

  await assert.rejects(() => a.node.addPeer(a.base, a.linkToken), error => error.code === 'SELF_PEER')
  await assert.rejects(() => a.node.addPeer('ftp://example.invalid', b.linkToken), error => error.code === 'BAD_PEER_URL')

  const restarted = new NodeService({ rootDir: b.node.rootDir, secretStore: b.secrets, logger: { info() {}, warn() {} } })
  await restarted.init()
  await restarted.reconnectPeers()
  assert.equal(restarted.listPeers().find(peer => peer.nodeId === a.node.nodeId)?.online, true)
  await restarted.dispose()
})

test('TC-3 移除关联撤销双方凭据，轮换本节点互联口令不影响已有对端', async t => {
  const a = await startNode(t, 'tc3a')
  const b = await startNode(t, 'tc3b')
  const c = await startNode(t, 'tc3c')
  await a.node.addPeer(b.base, b.linkToken)
  await a.node.addPeer(c.base, c.linkToken)
  assert.equal((await a.node.testPeer(b.node.nodeId)).online, true)
  assert.equal((await a.node.testPeer(c.node.nodeId)).online, true)

  const oldLink = await a.config.getLinkToken()
  const rotated = await a.config.rotateLinkToken()
  assert.equal((await b.node.testPeer(a.node.nodeId)).online, true)
  assert.equal((await c.node.testPeer(a.node.nodeId)).online, true)

  const d = await startNode(t, 'tc3d')
  await assert.rejects(() => d.node.addPeer(a.base, oldLink), error => error.code === 'PEER_AUTH_FAILED')
  await d.node.addPeer(a.base, rotated.token)
  assert.ok(d.node.listPeers().some(peer => peer.nodeId === a.node.nodeId))

  assert.ok(await a.node.getInboundCredential(b.node.nodeId))
  assert.ok(await a.node.getOutboundCredential(b.node.nodeId))
  await a.node.removePeer(b.node.nodeId)
  assert.equal(a.node.listPeers().some(peer => peer.nodeId === b.node.nodeId), false)
  assert.equal(await a.node.getInboundCredential(b.node.nodeId), undefined)
  assert.equal(await a.node.getOutboundCredential(b.node.nodeId), undefined)
  assert.equal((await b.node.testPeer(a.node.nodeId)).online, false)
  assert.equal((await c.node.testPeer(a.node.nodeId)).online, true)
  await assert.rejects(() => a.node.removePeer('missing-node'), error => error.code === 'PEER_NOT_FOUND')
})

test('TC-5 任务凭据只用于本次尝试，唯一授予后换发且明文不落盘', async t => {
  const a = await startNode(t, 'tc5a')
  const b = await startNode(t, 'tc5b', { acceptWorkflows: ['probe'] })
  await a.node.addPeer(b.base, b.linkToken)

  let release
  const gate = new Promise(resolve => { release = resolve })
  const originalExecute = b.node.executeRemoteTask.bind(b.node)
  const accepted = []
  b.node.executeRemoteTask = async (offer, grant) => {
    accepted.push({ taskId: offer.taskId, attemptToken: grant.attemptToken })
    await gate
    return originalExecute(offer, grant)
  }

  const created = await a.node.createTask({
    title: '临时凭据范围', description: '探测临时凭据', workflow: 'probe', mode: 'network', probeReply: '好',
    offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 1,
  })
  await waitUntil(() => a.node.getTask(created.taskId)?.attempt?.grantedNodeId)
  await waitUntil(() => accepted.length === 1)
  const attemptToken = accepted[0].attemptToken

  const offerEntry = await waitUntil(() => a.traffic.find(entry => entry.url.includes('/api/node/v1/offers') && entry.body?.includes(created.taskId)))
  const offer = JSON.parse(offerEntry.body).offer
  const offerToken = offer.offerToken
  assert.ok(offerToken && attemptToken)
  assert.notEqual(offerToken, attemptToken)

  const viewText = JSON.stringify(a.node.getTask(created.taskId))
  assert.equal(viewText.includes(offerToken), false)
  assert.equal(viewText.includes(attemptToken), false)
  assert.equal(viewText.includes('attemptTokenHash'), false)
  const stateText = await readFile(join(a.node.tasksDir, created.taskId, 'state.json'), 'utf8')
  assert.equal(stateText.includes(offerToken), false)
  assert.equal(stateText.includes(attemptToken), false)

  const taskUrl = a.base + '/api/node/v1/tasks/' + created.taskId
  assert.equal((await fetch(taskUrl)).status, 401)
  assert.equal((await fetch(taskUrl, { headers: authorized(randomBytes(32).toString('base64url')) })).status, 401)
  assert.equal((await fetch(taskUrl, { headers: authorized(offerToken) })).status, 401)
  assert.equal((await fetch(taskUrl, { headers: authorized(attemptToken) })).status, 200)

  const second = await fetch(a.base + '/api/node/v1/tasks/' + created.taskId + '/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(offerToken) },
    body: JSON.stringify({ offerId: offer.offerId, attemptId: offer.attemptId, nodeId: randomUUID(), baseUrl: a.base, peerToken: randomBytes(32).toString('base64url') }),
  })
  assert.equal(second.status, 409)

  const wrongResult = await fetch(taskUrl + '/result', {
    method: 'POST', headers: { 'content-type': 'application/json', ...authorized('wrong-' + 'y'.repeat(40)) },
    body: JSON.stringify({ offerId: offer.offerId, attemptId: offer.attemptId, nodeId: b.node.nodeId, status: 'succeeded', summary: '不应成功', artifacts: [] }),
  })
  assert.equal(wrongResult.status, 401)

  const secondTask = await a.node.createTask({
    title: '另一任务', description: '验证任务范围', workflow: 'probe', mode: 'network', probeReply: '第二',
    offerTtlMs: 5000, taskDeadlineMs: 15000, maxHops: 1,
  })
  await waitUntil(() => a.node.getTask(secondTask.taskId)?.attempt?.grantedNodeId)
  assert.equal((await fetch(a.base + '/api/node/v1/tasks/' + secondTask.taskId, { headers: authorized(attemptToken) })).status, 401)

  release()
  const done = await a.node.waitForTask(created.taskId, { timeoutMs: 5000 })
  const done2 = await a.node.waitForTask(secondTask.taskId, { timeoutMs: 5000 })
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.equal(done2.status, 'succeeded', JSON.stringify(done2.error))
  assert.equal((await fetch(taskUrl, { headers: authorized(attemptToken) })).status, 403)
})

test('TC-6 任务临时凭据过期后关联仍保留并能继续派发新任务', async t => {
  const a = await startNode(t, 'tc6a')
  const b = await startNode(t, 'tc6b', { acceptWorkflows: ['probe'] })
  await a.node.addPeer(b.base, b.linkToken)

  let attemptToken = ''
  const originalExecute = b.node.executeRemoteTask.bind(b.node)
  b.node.executeRemoteTask = async (offer, grant) => {
    attemptToken = grant.attemptToken
    await new Promise(resolve => setTimeout(resolve, 1600))
  }

  const created = await a.node.createTask({
    title: '过期凭据', description: '超过截止时间不完成', workflow: 'probe', mode: 'network', probeReply: '太晚',
    offerTtlMs: 2000, taskDeadlineMs: 800, maxHops: 1,
  })
  await waitUntil(() => attemptToken)
  const taskUrl = a.base + '/api/node/v1/tasks/' + created.taskId
  assert.equal((await fetch(taskUrl, { headers: authorized(attemptToken) })).status, 200)
  const failed = await a.node.waitForTask(created.taskId, { timeoutMs: 4000 })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'EXECUTION_TIMEOUT')
  assert.equal((await fetch(taskUrl, { headers: authorized(attemptToken) })).status, 403)

  assert.ok(a.node.listPeers().some(peer => peer.nodeId === b.node.nodeId))
  assert.ok(b.node.listPeers().some(peer => peer.nodeId === a.node.nodeId))
  assert.equal((await a.node.testPeer(b.node.nodeId)).online, true)
  assert.equal((await b.node.testPeer(a.node.nodeId)).online, true)

  b.node.executeRemoteTask = originalExecute
  const next = await a.node.createTask({
    title: '过期后的新任务', description: '关联仍可用', workflow: 'probe', mode: 'network', probeReply: '仍可联系',
    offerTtlMs: 1500, taskDeadlineMs: 4000, maxHops: 1,
  })
  const done = await a.node.waitForTask(next.taskId, { timeoutMs: 5000 })
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.equal(done.result.summary, '仍可联系')
})

test('节点互联 RPC 可读取口令、添加测试和移除关联且不回显关联凭据', async t => {
  const a = await startNode(t, 'rpc-a')
  const b = await startNode(t, 'rpc-b')
  const revealed = await dispatchRpc('nodeLink.reveal', {}, { nodeConfiguration: a.config })
  assert.equal(revealed.token, a.linkToken)
  const added = await dispatchRpc('nodePeers.add', { baseUrl: b.base, linkToken: b.linkToken }, { nodeService: a.node })
  assert.equal(added.peer.nodeId, b.node.nodeId)
  const listed = await dispatchRpc('nodePeers.list', {}, { nodeService: a.node })
  assert.ok(listed.peers.some(peer => peer.nodeId === b.node.nodeId))
  assert.equal(JSON.stringify(listed).includes(await a.node.getOutboundCredential(b.node.nodeId)), false)
  const tested = await dispatchRpc('nodePeers.test', { nodeId: b.node.nodeId }, { nodeService: a.node })
  assert.equal(tested.peer.online, true)
  await dispatchRpc('nodePeers.remove', { nodeId: b.node.nodeId }, { nodeService: a.node })
  assert.equal((await dispatchRpc('nodePeers.list', {}, { nodeService: a.node })).peers.length, 0)
})
