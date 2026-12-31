import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, request as httpRequest } from 'node:http'
import { randomUUID } from 'node:crypto'
import { NodeService } from '../lib/node-service.mjs'
import { NodeConfiguration, LINK_TOKEN_REF } from '../lib/node-configuration.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'
import { dispatchRpc } from '../index.js'

const log = { info() {}, warn() {}, error() {} }

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}

async function makeNode(t, prefix = 'node') {
  const temp = await mkdtemp(join(tmpdir(), `dsh-workflow-catalog-${prefix}-`))
  const secrets = memorySecrets()
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs: 20, taskDeadlineMs: 15000 },
    logger: log, secretStore: secrets,
  })
  await node.init()
  t.after(async () => {
    try { await node.dispose() }
    finally { await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
  })
  return { node, temp, secrets }
}

function entryShape(overrides = {}) {
  return {
    nodeId: '', nodeName: '', nodeDescription: '', local: false, online: false, workflowName: '',
    description: '', revision: 0, selfChecked: false, taskPromptTemplate: null,
    lastConnectedAt: null, discoveryFetchedAt: null, ...overrides,
  }
}

function assertEntryShape(entry) {
  assert.deepEqual(Object.keys(entry).sort(), ['description', 'discoveryFetchedAt', 'lastConnectedAt', 'local', 'nodeDescription', 'nodeId', 'nodeName', 'online', 'revision', 'selfChecked', 'taskPromptTemplate', 'workflowName'])
}

const TEMPLATE = { prompt: '修复 {{bug}} 并提交评审', inputs: [{ label: 'bug 编号', hint: 'BUG-123', defaultValue: '', required: true }] }

test('本机目录：mock discoveryProvider 的字段、排序、模板克隆与非法项过滤', async t => {
  const { node } = await makeNode(t, 'local')
  let seenCaller = null
  const template = JSON.parse(JSON.stringify(TEMPLATE))
  node.discoveryProvider = ({ callerNodeId }) => {
    seenCaller = callerNodeId
    return {
      node: { name: '  本机节点  ', description: '本机描述' },
      workflows: [
        { name: 'zeta-flow', description: '末位流程', revision: 1, selfChecked: false },
        { name: 'alpha-flow', description: '甲流程', revision: 3, selfChecked: true, taskPromptTemplate: template },
        { name: '   ', description: '空白名称' },
        { description: '缺名称' },
        null,
        'text',
      ],
    }
  }
  const catalog = await node.taskWorkflowCatalog()
  assert.equal(catalog.localNodeId, node.nodeId)
  assert.equal(seenCaller, node.nodeId)
  assert.deepEqual(catalog.workflows, [
    entryShape({ nodeId: node.nodeId, nodeName: '本机节点', nodeDescription: '本机描述', local: true, online: true, workflowName: 'alpha-flow', description: '甲流程', revision: 3, selfChecked: true, taskPromptTemplate: JSON.parse(JSON.stringify(TEMPLATE)) }),
    entryShape({ nodeId: node.nodeId, nodeName: '本机节点', nodeDescription: '本机描述', local: true, online: true, workflowName: 'zeta-flow', description: '末位流程', revision: 1 }),
  ])
  assertEntryShape(catalog.workflows[0])
  const cloned = catalog.workflows[0].taskPromptTemplate
  assert.notEqual(cloned, template)
  cloned.inputs[0].label = '已被外部修改'
  const again = await node.taskWorkflowCatalog()
  assert.equal(again.workflows[0].taskPromptTemplate.inputs[0].label, 'bug 编号')
  assert.notEqual(again.workflows[0].taskPromptTemplate, catalog.workflows[0].taskPromptTemplate)
})

test('本机目录：模板无效值归 null，revision 与自检做类型防御', async t => {
  const { node } = await makeNode(t, 'local-defensive')
  node.discoveryProvider = () => ({
    node: { name: 42, description: null },
    workflows: [
      { name: 'bad-templates', taskPromptTemplate: [1, 2] },
      { name: 'string-template', taskPromptTemplate: 'prompt text' },
      { name: 'odd-revision', revision: '7.9', selfChecked: 'yes' },
      { name: 'neg-revision', revision: -3 },
    ],
  })
  const catalog = await node.taskWorkflowCatalog()
  const byName = new Map(catalog.workflows.map(item => [item.workflowName, item]))
  assert.equal(byName.get('bad-templates').taskPromptTemplate, null)
  assert.equal(byName.get('string-template').taskPromptTemplate, null)
  assert.equal(byName.get('odd-revision').revision, 7)
  assert.equal(byName.get('odd-revision').selfChecked, false)
  assert.equal(byName.get('neg-revision').revision, 0)
  assert.equal(byName.get('bad-templates').nodeName, '')
  assert.equal(byName.get('bad-templates').nodeDescription, '')
})

test('本机目录：discoveryProvider 缺失、抛错或返回垃圾时本机部分为空且不抛错', async t => {
  const { node } = await makeNode(t, 'local-empty')
  assert.deepEqual(await node.taskWorkflowCatalog(), { localNodeId: node.nodeId, workflows: [] })
  node.discoveryProvider = () => { throw new Error('provider 内部故障') }
  assert.deepEqual(await node.taskWorkflowCatalog(), { localNodeId: node.nodeId, workflows: [] })
  node.discoveryProvider = () => 'not-an-object'
  assert.deepEqual(await node.taskWorkflowCatalog(), { localNodeId: node.nodeId, workflows: [] })
  node.discoveryProvider = async () => { throw new Error('异步失败') }
  assert.deepEqual(await node.taskWorkflowCatalog(), { localNodeId: node.nodeId, workflows: [] })
})

test('真实 NodeConfiguration 流水线：本机已发布工作流进入目录', async t => {
  const { node, secrets } = await makeNode(t, 'config')
  const config = new NodeConfiguration({ rootDir: node.rootDir, nodeId: node.nodeId, secretStore: secrets, logger: log })
  await config.init()
  config.state.node.applied = { ...config.state.node.applied, name: '真实甲', description: '真实描述' }
  const saved = await config.saveWorkflow({ name: 'catalog-real', description: '真实流程' })
  await config.publishWorkflow(saved.id)
  node.discoveryProvider = ({ callerNodeId }) => config.discoveryFor(callerNodeId)
  const catalog = await node.taskWorkflowCatalog()
  const entry = catalog.workflows.find(item => item.workflowName === 'catalog-real')
  assert.ok(entry, '已发布工作流出现在目录')
  assert.equal(entry.local, true)
  assert.equal(entry.online, true)
  assert.equal(entry.nodeId, node.nodeId)
  assert.equal(entry.nodeName, '真实甲')
  assert.equal(entry.description, '真实流程')
  assert.equal(entry.revision >= 1, true)
})

async function makeLinkedNode(t) {
  const { node } = await makeNode(t, 'peers')
  node.discoveryProvider = () => ({
    node: { name: 'LocalNode', description: '本机' },
    workflows: [
      { name: 'shared-flow', description: '本机同名', revision: 9, selfChecked: true },
      { name: 'aaa-local', revision: 1 },
    ],
  })
  const idA = randomUUID()
  const idB = randomUUID()
  const idNoDiscovery = randomUUID()
  const idEmptyDiscovery = randomUUID()
  await node.upsertPeer({
    nodeId: idA, baseUrl: 'http://127.0.0.1:55001', online: true,
    discovery: {
      nodeId: idA, baseUrl: 'http://127.0.0.1:55001', protocolVersion: 5,
      name: 'ZetaRemote', description: '乙远端', generatedAt: '', fetchedAt: '2026-01-02T00:00:00.000Z',
      workflows: [
        { name: 'shared-flow', description: '来自乙', revision: 2, selfChecked: false, taskPromptTemplate: JSON.parse(JSON.stringify(TEMPLATE)) },
        { name: 'zeta-only', description: '', revision: 0, selfChecked: false },
      ],
    },
  })
  await node.upsertPeer({
    nodeId: idB, baseUrl: 'http://127.0.0.1:55002', online: true,
    discovery: {
      nodeId: idB, baseUrl: 'http://127.0.0.1:55002', protocolVersion: 5,
      name: 'AlphaRemote', description: '丙远端', generatedAt: '',
      workflows: [{ name: 'shared-flow' }],
    },
  })
  await node.upsertPeer({ nodeId: idNoDiscovery, baseUrl: 'http://127.0.0.1:55003', online: true })
  await node.upsertPeer({
    nodeId: idEmptyDiscovery, baseUrl: 'http://127.0.0.1:55004', online: true,
    discovery: { nodeId: idEmptyDiscovery, baseUrl: 'http://127.0.0.1:55004', protocolVersion: 5, name: 'EmptyRemote', description: '', generatedAt: '', workflows: [{ name: '  ' }, { name: '' }] },
  })
  await node.upsertPeer({ nodeId: idB, baseUrl: 'http://127.0.0.1:55002', online: false, lastError: '连接失败' })
  return { node, idA, idB, idNoDiscovery, idEmptyDiscovery }
}

test('多节点目录：本机在前、远端排序、离线与无发现节点、模板传递与固定形状', async t => {
  const { node, idA, idB, idNoDiscovery, idEmptyDiscovery } = await makeLinkedNode(t)
  const catalog = await node.taskWorkflowCatalog()
  assert.equal(catalog.localNodeId, node.nodeId)
  const rows = catalog.workflows.map(item => `${item.local ? 'L' : 'R'}:${item.nodeName}:${item.workflowName}`)
  assert.deepEqual(rows, [
    'L:LocalNode:aaa-local',
    'L:LocalNode:shared-flow',
    'R:AlphaRemote:shared-flow',
    'R:ZetaRemote:shared-flow',
    'R:ZetaRemote:zeta-only',
  ])
  for (const entry of catalog.workflows) assertEntryShape(entry)
  const localShared = catalog.workflows[1]
  assert.equal(localShared.local, true)
  assert.equal(localShared.online, true)
  assert.equal(localShared.revision, 9)
  assert.equal(localShared.selfChecked, true)
  assert.equal(localShared.taskPromptTemplate, null)
  assert.equal(localShared.lastConnectedAt, null)
  assert.equal(localShared.discoveryFetchedAt, null)
  const offline = catalog.workflows[2]
  assert.equal(offline.nodeId, idB)
  assert.equal(offline.local, false)
  assert.equal(offline.online, false)
  assert.equal(offline.description, '')
  assert.equal(offline.revision, 0)
  assert.equal(offline.selfChecked, false)
  assert.equal(offline.taskPromptTemplate, null)
  assert.equal(offline.discoveryFetchedAt, null)
  assert.equal(typeof offline.lastConnectedAt, 'string')
  const zetaShared = catalog.workflows[3]
  assert.equal(zetaShared.nodeId, idA)
  assert.equal(zetaShared.online, true)
  assert.equal(typeof zetaShared.lastConnectedAt, 'string')
  assert.deepEqual(zetaShared.taskPromptTemplate, JSON.parse(JSON.stringify(TEMPLATE)))
  assert.equal(catalog.workflows[4].discoveryFetchedAt, '2026-01-02T00:00:00.000Z')
  assert.equal(catalog.workflows.some(item => item.nodeId === idNoDiscovery), false)
  assert.equal(catalog.workflows.some(item => item.nodeId === idEmptyDiscovery), false)
})

test('远端来源类型防御：discovery 字段异常时归一空值且不抛错', async t => {
  const { node } = await makeNode(t, 'remote-defensive')
  await node.upsertPeer({
    nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:55010', online: true,
    discovery: { name: 123, description: {}, fetchedAt: 555, workflows: 'not-a-list' },
  })
  await node.upsertPeer({
    nodeId: randomUUID(), baseUrl: 'http://127.0.0.1:55011', online: 'yes',
    discovery: { name: 'WeirdNode', workflows: [{ name: 'odd-flow', revision: 'x', selfChecked: 1 }] },
  })
  const catalog = await node.taskWorkflowCatalog()
  assert.equal(catalog.workflows.length, 1)
  const entry = catalog.workflows[0]
  assert.equal(entry.nodeName, 'WeirdNode')
  assert.equal(entry.nodeDescription, '')
  assert.equal(entry.workflowName, 'odd-flow')
  assert.equal(entry.revision, 0)
  assert.equal(entry.selfChecked, false)
  assert.equal(entry.online, false)
  assert.equal(typeof entry.lastConnectedAt, 'string')
  assert.equal(entry.discoveryFetchedAt, null)
})

test('目录结果不泄漏地址、凭据与关联内部字段', async t => {
  const { node, idA } = await makeLinkedNode(t)
  await node.setOutboundCredential(idA, 'x'.repeat(64))
  await node.setInboundCredential(idA, 'y'.repeat(64))
  const catalog = await node.taskWorkflowCatalog()
  const text = JSON.stringify(catalog)
  for (const forbidden of ['baseUrl', 'http://', 'linkToken', 'peerToken', 'credential', 'TokenHash', 'schemaVersion', 'source', 'discoveryError', 'lastError', 'access']) {
    assert.equal(text.includes(forbidden), false, `目录不应包含 ${forbidden}`)
  }
  assert.equal(text.includes('55001'), false)
  assert.equal(text.includes('x'.repeat(64)), false)
  assert.equal(text.includes('y'.repeat(64)), false)
})

test('同名工作流来自不同节点时按节点区分并可分别选择', async t => {
  const { node, idA, idB } = await makeLinkedNode(t)
  const catalog = await node.taskWorkflowCatalog()
  const shared = catalog.workflows.filter(item => item.workflowName === 'shared-flow')
  assert.equal(shared.length, 3)
  assert.deepEqual(shared.map(item => item.nodeId), [node.nodeId, idB, idA])
  assert.deepEqual(shared.map(item => item.local), [true, false, false])
})

test('RPC workflow.catalog 返回目录且不影响其他 RPC', async t => {
  const { node } = await makeLinkedNode(t)
  const viaRpc = await dispatchRpc('workflow.catalog', {}, { nodeService: node })
  const direct = await node.taskWorkflowCatalog()
  assert.deepEqual(viaRpc, direct)
  assert.equal(viaRpc.localNodeId, node.nodeId)
  assert.ok(Array.isArray(viaRpc.workflows))
})

function rawPost(base, path, headers, payload) {
  return new Promise((resolve, reject) => {
    let status = 0
    const request = httpRequest(base + path, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', ...headers } }, response => {
      status = response.statusCode
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }))
    })
    request.setTimeout(60000, () => request.destroy(new Error('请求超时')))
    request.on('error', error => {
      if (status) resolve({ status, reset: true })
      else reject(error)
    })
    request.end(payload)
  })
}

function isConnectionReset(error) { return ['ECONNRESET', 'EPIPE'].includes(error?.code) }

async function sendExpectingRejection(base, path, headers, payload) {
  try {
    const result = await rawPost(base, path, headers, payload)
    assert.equal(result.status, 413, `超限请求应被 413 拒绝，实际 ${result.status}${result.reset ? '（响应中断）' : ''}`)
    if (!result.reset) assert.equal(result.body?.error?.code, 'BODY_TOO_LARGE')
    return result
  } catch (error) {
    assert.ok(isConnectionReset(error), `超限请求只允许 413 或连接重置，实际 ${error?.code || error?.message}`)
    return { reset: true }
  }
}

async function startRouterServer(t, node, { canAccessHuman = async () => true } = {}) {
  const router = new NodeRequestRouter({ nodeService: node, canAccessHuman, logger: log })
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
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }))
  return `http://127.0.0.1:${server.address().port}`
}

test('HTTP GET /api/workflow-catalog：人工鉴权门与响应形状', async t => {
  const { node } = await makeLinkedNode(t)
  const base = await startRouterServer(t, node, { canAccessHuman: async req => req.headers['x-human'] === 'yes' })
  const denied = await fetch(base + '/api/workflow-catalog')
  assert.equal(denied.status, 401)
  const deniedBody = await denied.json()
  assert.equal(deniedBody.ok, false)
  assert.equal(deniedBody.error.code, 'LOGIN_REQUIRED')
  const allowed = await fetch(base + '/api/workflow-catalog', { headers: { 'x-human': 'yes' } })
  assert.equal(allowed.status, 200)
  const body = await allowed.json()
  assert.equal(body.ok, true)
  assert.equal(body.localNodeId, node.nodeId)
  assert.deepEqual(body.workflows, (await node.taskWorkflowCatalog()).workflows)
  const wrongMethod = await fetch(base + '/api/workflow-catalog', { method: 'POST', headers: { 'x-human': 'yes' } })
  assert.equal(wrongMethod.status, 404)
  const nodeProtocol = await fetch(base + '/api/node/v1/identity', { headers: { 'x-human': 'no' } })
  assert.equal(nodeProtocol.status, 401)
  const nodeProtocolBody = await nodeProtocol.json()
  assert.equal(nodeProtocolBody.error.code, 'NODE_AUTH_INVALID')
})

test('WebTaskServer 端到端：未登录 401，登录后可读取目录形状', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-workflow-catalog-web-'))
  t.after(async () => {
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
  const nodeService = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0 },
    logger: log,
  })
  await nodeService.init()
  t.after(() => nodeService.dispose())
  nodeService.discoveryProvider = () => ({
    node: { name: '网页节点', description: '网页描述' },
    workflows: [{ name: 'web-flow', description: '网页流程', revision: 4, selfChecked: true, taskPromptTemplate: JSON.parse(JSON.stringify(TEMPLATE)) }],
  })
  const passphrase = 'catalog-passphrase-123'
  const web = new WebTaskServer({ nodeService, getPassphrase: async () => passphrase, requirePassphrase: true, logger: log })
  await web.sync()
  t.after(() => web.stop())
  const base = `http://127.0.0.1:${web.boundPort}`
  const anonymous = await fetch(base + '/api/workflow-catalog')
  assert.equal(anonymous.status, 401)
  assert.equal((await anonymous.json()).error.code, 'LOGIN_REQUIRED')
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  assert.ok(cookie)
  const withCookie = await fetch(base + '/api/workflow-catalog', { headers: { cookie } })
  assert.equal(withCookie.status, 200)
  const body = await withCookie.json()
  assert.equal(body.ok, true)
  assert.equal(body.localNodeId, nodeService.nodeId)
  assert.deepEqual(body.workflows, [
    entryShape({ nodeId: nodeService.nodeId, nodeName: '网页节点', nodeDescription: '网页描述', local: true, online: true, workflowName: 'web-flow', description: '网页流程', revision: 4, selfChecked: true, taskPromptTemplate: JSON.parse(JSON.stringify(TEMPLATE)) }),
  ])
  const withBearer = await fetch(base + '/api/workflow-catalog', { headers: { authorization: `Bearer ${passphrase}` } })
  assert.equal(withBearer.status, 200)
  const badBearer = await fetch(base + '/api/workflow-catalog', { headers: { authorization: 'Bearer wrong-passphrase' } })
  assert.equal(badBearer.status, 401)
})

function bulkWorkflows() {
  return Array.from({ length: 200 }, (_, index) => ({
    name: `bulk-flow-${String(index).padStart(3, '0')}`,
    description: '批量说明内容'.repeat(60),
    revision: index + 1,
    selfChecked: index % 2 === 0,
    taskPromptTemplate: {
      prompt: '批量模板提示词'.repeat(500),
      inputs: Array.from({ length: 12 }, (_, slot) => ({ label: `输入${index}-${slot}`, hint: '提示'.repeat(60), defaultValue: '默认值'.repeat(150), required: slot % 2 === 0 })),
    },
  }))
}

async function makeLinkedPair(t) {
  const a = await makeNode(t, 'bulk-a')
  const b = await makeNode(t, 'bulk-b')
  b.node.discoveryProvider = () => ({ node: { name: '小节点乙', description: '接收端' }, workflows: [] })
  const base = await startRouterServer(t, b.node)
  await b.node.setPublicBaseUrl(base)
  await a.node.setPublicBaseUrl('http://127.0.0.1:1')
  const linkToken = 'k'.repeat(48)
  await b.secrets.set(LINK_TOKEN_REF, linkToken)
  return { a, b, base, linkToken }
}

test('发现交换载荷超过旧 4MB 上限：200 条带模板工作流关联成功且无 discoveryError', async t => {
  const { a, b, base, linkToken } = await makeLinkedPair(t)
  a.node.discoveryProvider = () => ({ node: { name: '大目录甲', description: '载荷测试节点' }, workflows: bulkWorkflows() })
  const summaryBytes = Buffer.byteLength(JSON.stringify(a.node.nodeSummaryFor(b.node.nodeId)))
  assert.ok(summaryBytes > 4 * 1024 * 1024, `发现摘要应超过旧 4MB 上限，实际 ${summaryBytes} 字节`)
  const peerOnA = await a.node.addPeer(base, linkToken)
  assert.equal(peerOnA.online, true)
  assert.equal(peerOnA.discoveryError, null)
  assert.equal(peerOnA.discovery.nodeId, b.node.nodeId)
  const peersB = await b.node.peersView()
  const peerOnB = peersB.find(peer => peer.nodeId === a.node.nodeId)
  assert.ok(peerOnB, '接收端应记录发起端关联')
  assert.equal(peerOnB.discoveryError, null)
  assert.equal(peerOnB.discovery.workflows.length, 200)
  const first = peerOnB.discovery.workflows[0]
  assert.equal(first.name, 'bulk-flow-000')
  assert.equal(first.revision, 1)
  assert.equal(first.selfChecked, true)
  assert.ok(first.taskPromptTemplate.prompt.length > 1000, '模板 prompt 应随发现交换保留')
  assert.equal(first.taskPromptTemplate.inputs.length, 12)
  const catalog = await b.node.taskWorkflowCatalog()
  const remoteEntry = catalog.workflows.find(item => item.nodeId === a.node.nodeId && item.workflowName === 'bulk-flow-000')
  assert.ok(remoteEntry)
  assert.equal(remoteEntry.local, false)
  assert.ok(remoteEntry.taskPromptTemplate.prompt.length > 1000)
})

test('请求体上限边界：超限请求被拒绝且无副作用，24MB 以内成功，其他路由仍按 1MB 上限', async t => {
  const { a, b, base, linkToken } = await makeLinkedPair(t)
  await a.node.addPeer(base, linkToken)
  const inbound = await b.node.getInboundCredential(a.node.nodeId)
  assert.ok(inbound)
  const nodeHeaders = { authorization: `Bearer ${inbound}`, 'x-node-id': a.node.nodeId }
  const baseline = await rawPost(base, '/api/node/v1/discovery', nodeHeaders, JSON.stringify({ protocolVersion: 5, discovery: { nodeId: a.node.nodeId, protocolVersion: 5, name: '基线名称', description: '', workflows: [{ name: 'baseline-flow', revision: 1 }], generatedAt: '' } }))
  assert.equal(baseline.status, 200)
  const taskCountBefore = (await b.node.listTasks()).length
  const probeJoinId = randomUUID()
  await sendExpectingRejection(base, '/api/node/v1/peers/join', { authorization: `Bearer ${linkToken}` }, JSON.stringify({ protocolVersion: 5, nodeId: probeJoinId, baseUrl: 'http://127.0.0.1:2', peerToken: 'z'.repeat(64), pad: 'p'.repeat(1536 * 1024) }))
  assert.equal(b.node.listPeers().some(peer => peer.nodeId === probeJoinId), false, '超限关联请求不得写入关联')
  await sendExpectingRejection(base, '/api/node-tasks', {}, JSON.stringify({ title: 'x', description: 'y', pad: 'q'.repeat(1536 * 1024) }))
  assert.equal((await b.node.listTasks()).length, taskCountBefore, '超限任务请求不得写入任务')
  await sendExpectingRejection(base, '/api/node/v1/discovery', nodeHeaders, JSON.stringify({ protocolVersion: 5, discovery: { nodeId: a.node.nodeId, protocolVersion: 5, name: '超限名称', description: '', workflows: [], pad: 'x'.repeat(25 * 1024 * 1024) } }))
  const afterOversize = (await b.node.peersView()).find(peer => peer.nodeId === a.node.nodeId)
  assert.equal(afterOversize.discovery.name, '基线名称', '超限发现请求不得改动发现数据')
  assert.equal(afterOversize.discoveryError, null)
  const small = await rawPost(base, '/api/node/v1/discovery', nodeHeaders, JSON.stringify({ protocolVersion: 5, discovery: { nodeId: a.node.nodeId, protocolVersion: 5, name: '小更新', description: '', workflows: [{ name: 'small-update', revision: 1 }], generatedAt: '' } }))
  assert.equal(small.status, 200)
  const refreshed = (await b.node.peersView()).find(peer => peer.nodeId === a.node.nodeId)
  assert.equal(refreshed.discovery.name, '小更新')
  assert.equal(refreshed.discoveryError, null)
})
