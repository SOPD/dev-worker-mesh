import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeConfiguration } from '../lib/node-configuration.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { dispatchRpc } from '../index.js'
import { normalizeDiscovery } from '../lib/peer-policy.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

function authorized(token) { return { authorization: 'Bearer ' + token } }

async function startNode(t, name) {
  const temp = await mkdtemp(join(tmpdir(), `dsh-node-discovery-${name}-`))
  const secrets = memorySecrets()
  const logger = { info() {}, warn() {} }
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs: 20, taskDeadlineMs: 15000 },
    logger, secretStore: secrets,
  })
  await node.init()
  const config = new NodeConfiguration({ rootDir: node.rootDir, nodeId: node.nodeId, secretStore: secrets, logger })
  await config.init()
  node.discoveryProvider = ({ callerNodeId }) => config.discoveryFor(callerNodeId)
  const linkToken = await config.getLinkToken()
  const router = new NodeRequestRouter({ nodeService: node, canAccessHuman: async () => true, logger })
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
  return { node, config, server, base, temp, secrets, linkToken }
}

async function setNodeIdentity(config, name, description) {
  config.state.node.applied = { ...config.state.node.applied, name, description }
}

async function publishWorkflow(config, { name, description = '流程说明', access }) {
  const saved = await config.saveWorkflow({ name, description, ...(access ? { access } : {}) })
  return config.publishWorkflow(saved.id)
}

test('normalizeDiscovery 归一、截断并拒绝非法输入', () => {
  const nodeId = randomUUID()
  const valid = normalizeDiscovery({
    nodeId: nodeId.toUpperCase(), name: '  节点甲  ', description: 'x'.repeat(1500),
    baseUrl: 'http://Example.COM:8080/x/', protocolVersion: 5, generatedAt: '2026-01-01T00:00:00.000Z',
    workflows: Array.from({ length: 250 }, (_, index) => ({ name: `w-${index}`, description: 'd', revision: index, selfChecked: index % 2 === 0, id: 'workflow-secret', access: { scope: 'owner', nodeIds: ['x'] } })),
  })
  assert.ok(valid)
  assert.equal(valid.nodeId, nodeId)
  assert.equal(valid.name, '节点甲')
  assert.equal(valid.description.length, 1000)
  assert.equal(valid.baseUrl, 'http://example.com:8080/x')
  assert.equal(valid.protocolVersion, 5)
  assert.equal(valid.generatedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(valid.workflows.length, 200)
  assert.deepEqual(Object.keys(valid.workflows[0]).sort(), ['description', 'name', 'revision', 'selfChecked', 'taskPromptTemplate'])
  assert.equal(valid.workflows[0].taskPromptTemplate, null)
  assert.equal(valid.workflows[0].selfChecked, true)
  assert.equal(valid.workflows[1].selfChecked, false)
  assert.equal(normalizeDiscovery(null), null)
  assert.equal(normalizeDiscovery('text'), null)
  assert.equal(normalizeDiscovery({ nodeId: 'not-a-uuid', protocolVersion: 5 }), null)
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 'abc' }), null)
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 0 }), null)
  const noWorkflows = normalizeDiscovery({ nodeId, protocolVersion: 5, workflows: [null, 3, { name: '' }, { name: 'ok' }] })
  assert.equal(noWorkflows.workflows.length, 1)
  assert.deepEqual(noWorkflows.workflows[0], { name: 'ok', description: '', revision: 0, selfChecked: false, taskPromptTemplate: null })
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 5, baseUrl: 'ftp://x/' }).baseUrl, '')
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 5, baseUrl: 'http://user:pass@example.com/path' }).baseUrl, '')
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 5, baseUrl: 'https://user@example.com/' }).baseUrl, '')
  assert.equal(normalizeDiscovery({ nodeId, protocolVersion: 5, baseUrl: 'http://example.com:8080/ok' }).baseUrl, 'http://example.com:8080/ok')
  const withTemplate = normalizeDiscovery({ nodeId, protocolVersion: 5, workflows: [
    { name: 'tpl-a', taskPromptTemplate: { prompt: '  ' + 'p'.repeat(9000) + '  ', inputs: [{ label: ' branch ', hint: ' ' + 'h'.repeat(300), default: 'main' }, { label: 'branch', hint: 'dup' }, { label: '  ', hint: 'x' }, 'bad', { label: 'mode', defaultValue: 'fast', default: 'slow', required: 'yes' }, { label: 'strict', required: true }] } },
    { name: 'tpl-b', taskPromptTemplate: 'not-an-object' },
    { name: 'tpl-c', taskPromptTemplate: { prompt: '   ', inputs: [{ label: '' }] } },
  ] })
  assert.equal(withTemplate.workflows[0].taskPromptTemplate.prompt.length, 8000)
  assert.deepEqual(withTemplate.workflows[0].taskPromptTemplate.inputs, [
    { label: 'branch', hint: 'h'.repeat(200), defaultValue: 'main', required: false },
    { label: 'mode', hint: '', defaultValue: 'fast', required: false },
    { label: 'strict', hint: '', defaultValue: '', required: true },
  ])
  assert.equal(withTemplate.workflows[1].taskPromptTemplate, null)
  assert.equal(withTemplate.workflows[2].taskPromptTemplate, null)
  assert.ok(withTemplate.workflows.every(item => 'taskPromptTemplate' in item))
})

test('discoveryFor 按调用方过滤四档范围并隐藏草稿与归档', async t => {
  const a = await startNode(t, 'scope')
  await setNodeIdentity(a.config, '发现甲', '甲节点描述')
  const remoteCaller = randomUUID()
  await publishWorkflow(a.config, { name: 'alpha-public', access: { scope: 'public' } })
  await publishWorkflow(a.config, { name: 'beta-owner', access: { scope: 'owner' } })
  await publishWorkflow(a.config, { name: 'gamma-explicit', access: { scope: 'explicit' } })
  await publishWorkflow(a.config, { name: 'delta-nodes', access: { scope: 'nodes', nodeIds: [remoteCaller] } })
  await publishWorkflow(a.config, { name: 'epsilon-default-scope' })
  const draftOnly = await a.config.saveWorkflow({ name: 'zeta-draft', description: '草稿' })
  const archived = await publishWorkflow(a.config, { name: 'eta-archived' })
  await a.config.archiveWorkflow(archived.id)
  assert.equal(draftOnly.published, null)

  const forRemote = a.config.discoveryFor(remoteCaller)
  assert.deepEqual(forRemote.node, { name: '发现甲', description: '甲节点描述' })
  const remoteNames = forRemote.workflows.map(item => item.name)
  assert.deepEqual(remoteNames, ['alpha-public', 'delta-nodes', 'gamma-explicit'])
  assert.equal(remoteNames.includes('epsilon-default-scope'), false)
  for (const item of forRemote.workflows) assert.deepEqual(Object.keys(item).sort(), ['description', 'name', 'revision', 'selfChecked', 'taskPromptTemplate'])
  const serialized = JSON.stringify(forRemote)
  assert.equal(serialized.includes('"access"'), false)
  assert.equal(serialized.includes('nodeIds'), false)
  assert.equal(serialized.includes('"flow"'), false)
  assert.equal(serialized.includes('"resources"'), false)
  assert.equal(serialized.includes('"permissions"'), false)
  assert.equal(serialized.includes('credential'), false)

  const forOwner = a.config.discoveryFor(a.config.nodeId)
  const ownerNames = forOwner.workflows.map(item => item.name)
  assert.ok(ownerNames.includes('beta-owner'))
  assert.ok(ownerNames.includes('epsilon-default-scope'))

  const anonymous = a.config.discoveryFor('')
  assert.deepEqual(anonymous.workflows.map(item => item.name), ['alpha-public'])
})

test('discoveryFor 最多返回 200 条工作流摘要', async t => {
  const a = await startNode(t, 'cap')
  const records = a.config.state.workflows.records
  for (let index = 0; index < 205; index++) {
    const id = `workflow-cap-${index}`
    const definition = { id, name: `cap-${String(index).padStart(3, '0')}`, description: 'd', revision: 1, resources: [], permissions: [], access: { scope: 'public', nodeIds: [] } }
    records[id] = { id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archived: false, draft: definition, published: definition }
  }
  const result = a.config.discoveryFor(randomUUID())
  assert.equal(result.workflows.length, 200)
})

test('关联后双方 peersView 保存对方发现信息且协议为 5', async t => {
  const a = await startNode(t, 'link-a')
  const b = await startNode(t, 'link-b')
  await setNodeIdentity(a.config, '甲', '甲描述')
  await setNodeIdentity(b.config, '乙', '乙描述')
  await publishWorkflow(b.config, { name: 'b-public', access: { scope: 'public' } })
  await publishWorkflow(b.config, { name: 'b-owner', access: { scope: 'owner' } })
  await publishWorkflow(a.config, { name: 'a-public', access: { scope: 'public' } })
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const peersA = await a.node.peersView()
  const peerB = peersA.find(peer => peer.nodeId === b.node.nodeId)
  assert.ok(peerB)
  assert.equal(peerB.credentialConfigured, true)
  assert.equal(peerB.discovery.nodeId, b.node.nodeId)
  assert.equal(peerB.discovery.name, '乙')
  assert.equal(peerB.discovery.description, '乙描述')
  assert.equal(peerB.discovery.protocolVersion, 5)
  assert.equal(peerB.discovery.baseUrl, b.base)
  assert.ok(peerB.discovery.generatedAt)
  assert.ok(peerB.discovery.fetchedAt)
  assert.deepEqual(peerB.discovery.workflows.map(item => item.name), ['b-public'])
  assert.equal(peerB.discoveryError, null)
  const peersB = await b.node.peersView()
  const peerA = peersB.find(peer => peer.nodeId === a.node.nodeId)
  assert.equal(peerA.discovery.name, '甲')
  assert.deepEqual(peerA.discovery.workflows.map(item => item.name), ['a-public'])
  const outbound = await a.node.getOutboundCredential(b.node.nodeId)
  const inbound = await a.node.getInboundCredential(b.node.nodeId)
  const viewText = JSON.stringify(peersA) + JSON.stringify(peersB)
  assert.equal(viewText.includes(outbound), false)
  assert.equal(viewText.includes(inbound), false)
  assert.equal(viewText.includes(a.linkToken), false)
  assert.equal(viewText.includes(b.linkToken), false)
})

test('identity 未认证 401，关联后返回节点摘要与可见工作流', async t => {
  const a = await startNode(t, 'ident-a')
  const b = await startNode(t, 'ident-b')
  await setNodeIdentity(a.config, '身份甲', '身份描述')
  await publishWorkflow(a.config, { name: 'ident-public', access: { scope: 'public' } })
  await publishWorkflow(a.config, { name: 'ident-owner', access: { scope: 'owner' } })
  assert.equal((await fetch(a.base + '/api/node/v1/identity')).status, 401)
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const token = await b.node.getOutboundCredential(a.node.nodeId)
  const response = await fetch(a.base + '/api/node/v1/identity', { headers: authorized(token) })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.nodeId, a.node.nodeId)
  assert.equal(body.protocolVersion, 5)
  assert.equal(body.baseUrl, a.base)
  assert.equal(body.name, '身份甲')
  assert.equal(body.description, '身份描述')
  assert.ok(body.generatedAt)
  assert.deepEqual(body.workflows.map(item => item.name), ['ident-public'])
  const text = JSON.stringify(body)
  assert.equal(text.includes(token), false)
  assert.equal(text.includes('"access"'), false)
  assert.equal(text.includes('ident-owner'), false)
})

test('nodePeers.discover 刷新双方新增工作流', async t => {
  const a = await startNode(t, 'disc-a')
  const b = await startNode(t, 'disc-b')
  await setNodeIdentity(a.config, '发现甲', '')
  await setNodeIdentity(b.config, '发现乙', '')
  await publishWorkflow(b.config, { name: 'alpha-flow', access: { scope: 'public' } })
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const before = (await a.node.peersView()).find(peer => peer.nodeId === b.node.nodeId)
  assert.deepEqual(before.discovery.workflows.map(item => item.name), ['alpha-flow'])
  await publishWorkflow(b.config, { name: 'beta-flow', access: { scope: 'public' } })
  const discovered = await dispatchRpc('nodePeers.discover', { nodeId: b.node.nodeId }, { nodeService: a.node })
  assert.deepEqual(discovered.peer.discovery.workflows.map(item => item.name), ['alpha-flow', 'beta-flow'])
  await publishWorkflow(a.config, { name: 'gamma-flow', access: { scope: 'public' } })
  const back = await dispatchRpc('nodePeers.discover', { nodeId: a.node.nodeId }, { nodeService: b.node })
  assert.deepEqual(back.peer.discovery.workflows.map(item => item.name), ['gamma-flow'])
  await assert.rejects(() => dispatchRpc('nodePeers.discover', { nodeId: randomUUID() }, { nodeService: a.node }), error => error.code === 'PEER_NOT_FOUND')
})

test('发现交换失败不影响已建立的关联并记录 discoveryError', async t => {
  const a = await startNode(t, 'fail-a')
  const b = await startNode(t, 'fail-b')
  a.node.fetchImpl = async (url, init) => {
    if (String(url).includes('/api/node/v1/discovery')) throw new TypeError('discovery unavailable')
    return fetch(url, init)
  }
  const peer = await a.node.addPeer(b.base, b.linkToken)
  assert.equal(peer.nodeId, b.node.nodeId)
  assert.equal(peer.online, true)
  assert.equal(peer.discovery, null)
  assert.ok(peer.discoveryError.includes('discovery unavailable'))
  const peers = await a.node.peersView()
  const stored = peers.find(item => item.nodeId === b.node.nodeId)
  assert.ok(stored.discoveryError.includes('discovery unavailable'))
  assert.ok(await a.node.getOutboundCredential(b.node.nodeId))
  assert.ok(await a.node.getInboundCredential(b.node.nodeId))
})

test('协议版本不一致时关联不成功且不留半关联', async t => {
  const a = await startNode(t, 'proto-a')
  const fakeNodeId = randomUUID()
  const fakePeerToken = randomBytes(32).toString('base64url')
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, nodeId: fakeNodeId, baseUrl: 'http://127.0.0.1:9', protocolVersion: 3, peerToken: fakePeerToken }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}`
  await assert.rejects(() => a.node.addPeer(base, randomBytes(32).toString('base64url')), error => error.code === 'PEER_PROTOCOL_MISMATCH' && error.status === 409)
  assert.equal(a.node.listPeers().length, 0)
  assert.equal([...a.secrets.values.keys()].filter(ref => String(ref).startsWith('node-peer-')).length, 0)
  const wrongVersion = await a.node.handlePeerJoin({ nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:9', peerToken: fakePeerToken, protocolVersion: 3 }).then(() => null, error => error)
  assert.equal(wrongVersion.code, 'PEER_PROTOCOL_MISMATCH')
  const missingVersion = await a.node.handlePeerJoin({ nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:9', peerToken: fakePeerToken }).then(() => null, error => error)
  assert.equal(missingVersion.code, 'PEER_PROTOCOL_MISMATCH')
  assert.equal(a.node.listPeers().length, 0)
})
test('对端发现响应剥离地址凭据且错误节点 ID 不保存快照', async t => {
  const a = await startNode(t, 'snap-a')
  const peerId = randomUUID()
  const foreignId = randomUUID()
  let discoveryNodeId = peerId
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, protocolVersion: 5, nodeId: peerId, discovery: { nodeId: discoveryNodeId, protocolVersion: 5, name: '假节点', description: '', baseUrl: 'http://user:pass@127.0.0.1:9/', workflows: [], generatedAt: '' } }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }))
  const fakeBase = `http://127.0.0.1:${server.address().port}`
  await a.node.upsertPeer({ nodeId: peerId, baseUrl: fakeBase, online: true })
  await a.node.setOutboundCredential(peerId, randomBytes(32).toString('base64url'))
  const readPeerTexts = async () => {
    const files = await readdir(a.node.peersDir)
    return Promise.all(files.map(file => readFile(join(a.node.peersDir, file), 'utf8')))
  }
  const first = await dispatchRpc('nodePeers.discover', { nodeId: peerId }, { nodeService: a.node })
  assert.equal(first.peer.discovery.nodeId, peerId)
  assert.equal(first.peer.discovery.baseUrl, '')
  assert.equal(first.peer.discoveryError, null)
  assert.equal((await readPeerTexts()).some(text => text.includes('user:pass')), false)
  discoveryNodeId = foreignId
  await assert.rejects(() => dispatchRpc('nodePeers.discover', { nodeId: peerId }, { nodeService: a.node }), error => error.code === 'DISCOVERY_NODE_MISMATCH')
  const texts = await readPeerTexts()
  assert.equal(texts.some(text => text.includes(foreignId)), false)
  const stored = a.node.listPeers().find(peer => peer.nodeId === peerId)
  assert.equal(stored.discovery.nodeId, peerId)
  assert.ok(stored.discoveryError.includes('不一致'))
})

test('identity 与 discovery 响应只含归一后的摘要字段', async t => {
  const a = await startNode(t, 'summary-a')
  const b = await startNode(t, 'summary-b')
  await setNodeIdentity(a.config, '摘要甲', '摘要描述')
  await publishWorkflow(a.config, { name: 'sum-public', access: { scope: 'public' } })
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const secret = 'sk-' + 'z'.repeat(40)
  a.node.discoveryProvider = () => ({
    node: { name: '摘要甲', description: '摘要描述', ownerId: 'owner-secret', token: secret },
    workflows: [{ name: 'sum-public', description: 'd', revision: 1, selfChecked: false, access: { scope: 'public' }, credentials: secret, flow: { name: 'f' }, resources: ['r'], id: 'wf-secret-id' }],
    extra: secret,
  })
  const token = await b.node.getOutboundCredential(a.node.nodeId)
  const identity = await (await fetch(a.base + '/api/node/v1/identity', { headers: authorized(token) })).json()
  assert.equal(identity.nodeId, a.node.nodeId)
  assert.equal(identity.name, '摘要甲')
  assert.deepEqual(identity.workflows, [{ name: 'sum-public', description: 'd', revision: 1, selfChecked: false, taskPromptTemplate: null }])
  const discoveryResponse = await fetch(a.base + '/api/node/v1/discovery', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorized(token) },
    body: JSON.stringify({ protocolVersion: 5, discovery: { nodeId: b.node.nodeId, protocolVersion: 5, name: '乙', workflows: [] } }),
  })
  assert.equal(discoveryResponse.status, 200)
  const discoveryBody = await discoveryResponse.json()
  assert.equal(discoveryBody.protocolVersion, 5)
  assert.deepEqual(discoveryBody.discovery.workflows, [{ name: 'sum-public', description: 'd', revision: 1, selfChecked: false, taskPromptTemplate: null }])
  const text = JSON.stringify(identity) + JSON.stringify(discoveryBody)
  assert.equal(text.includes(secret), false)
  assert.equal(text.includes('owner-secret'), false)
  assert.equal(text.includes('wf-secret-id'), false)
  assert.equal(text.includes('"access"'), false)
  assert.equal(text.includes('"flow"'), false)
  assert.equal(text.includes('"resources"'), false)
  assert.equal(text.includes('"credentials"'), false)
})

test('超过 1MB 的发现交换载荷可以成功', async t => {
  const a = await startNode(t, 'big-a')
  const b = await startNode(t, 'big-b')
  const records = a.config.state.workflows.records
  for (let index = 0; index < 205; index++) {
    const id = `workflow-big-${index}`
    const definition = { id, name: `big-${String(index).padStart(3, '0')}`, description: '描'.repeat(4000), revision: 1, resources: [], permissions: [], access: { scope: 'public', nodeIds: [] } }
    records[id] = { id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archived: false, draft: definition, published: definition }
  }
  const summary = a.config.discoveryFor(randomUUID())
  assert.equal(summary.workflows.length, 200)
  assert.ok(Buffer.byteLength(JSON.stringify(summary), 'utf8') > 1024 * 1024)
  await a.node.addPeer(b.base, b.linkToken)
  const peersB = await b.node.peersView()
  const peerA = peersB.find(peer => peer.nodeId === a.node.nodeId)
  assert.equal(peerA.discovery.workflows.length, 200)
  assert.equal(peerA.discovery.workflows[0].description.length, 4000)
  assert.equal(peerA.discoveryError, null)
})
test('任务提示词模板随 discoveryFor 与关联发现交换携带且发布后冻结', async t => {
  const a = await startNode(t, 'tpl-a')
  const b = await startNode(t, 'tpl-b')
  const normalized = { prompt: '在 {{branch}} 上完成修复并回报', inputs: [{ label: 'branch', hint: '目标分支', defaultValue: 'main', required: true }] }
  const saved = await a.config.saveWorkflow({ name: 'tpl-flow', description: '带模板流程', access: { scope: 'public' }, taskPromptTemplate: { prompt: ' 在 {{branch}} 上完成修复并回报 ', inputs: [{ label: 'branch', hint: '目标分支', default: 'main', required: true }, { label: 'branch', hint: '重复只留第一个' }, { label: '   ', hint: '空标签丢弃' }] } })
  assert.deepEqual(saved.draft.taskPromptTemplate, normalized)
  await a.config.publishWorkflow(saved.id)
  const record = a.config.state.workflows.records[saved.id]
  assert.equal(record.published.templateId, undefined, '发布仍不携带旧执行模板')
  const summary = a.config.discoveryFor(randomUUID()).workflows.find(item => item.name === 'tpl-flow')
  assert.deepEqual(summary.taskPromptTemplate, record.published.taskPromptTemplate)
  assert.notEqual(summary.taskPromptTemplate, record.published.taskPromptTemplate)
  await a.node.addPeer(b.base, b.linkToken)
  await b.node.addPeer(a.base, a.linkToken)
  const peersB = await b.node.peersView()
  const peerA = peersB.find(peer => peer.nodeId === a.node.nodeId)
  assert.deepEqual(peerA.discovery.workflows.find(item => item.name === 'tpl-flow').taskPromptTemplate, normalized)
  await a.config.saveWorkflow({ id: saved.id, taskPromptTemplate: { prompt: '草稿改后的模板', inputs: [] } }, { expectedRevision: saved.draft.revision })
  const after = a.config.discoveryFor(randomUUID()).workflows.find(item => item.name === 'tpl-flow')
  assert.deepEqual(after.taskPromptTemplate, normalized, '发现摘要仍来自冻结的发布模板')
})
