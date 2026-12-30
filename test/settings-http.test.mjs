import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeService } from '../lib/node-service.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'
import { NodeConfiguration } from '../lib/node-configuration.mjs'
import { NodeAuditLog } from '../lib/audit.mjs'

const PASS = 'test-passphrase-123'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fail(code, message, status) { return Object.assign(new Error(message), { code, status }) }

class FakeNodeConfiguration {
  constructor() {
    this.nodeId = '11111111-1111-4111-8111-111111111111'
    this.tokenConfigured = true
    this.linkTokenConfigured = true
    this.accessTokenValue = 'current-access-token-value'
    this.linkTokenValue = 'link-token-value-abc'
    this.checkResult = { ok: true, canStart: true, items: [] }
    this.checkThrows = null
    this.applyThrows = null
    this.applyDelayMs = 0
    this.rotateThrows = null
    this.calls = []
    const applied = { revision: 7, name: '测试节点', host: '127.0.0.1', port: 8657, resources: [] }
    this.state = { node: { applied, desired: structuredClone(applied) } }
  }
  setSameBoth(mutate) {
    mutate(this.state.node.applied)
    this.state.node.desired = structuredClone(this.state.node.applied)
  }
  callsOf(name) { return this.calls.filter(item => item[0] === name) }
  async nodeView() {
    this.calls.push(['nodeView'])
    return { nodeId: this.nodeId, desired: structuredClone(this.state.node.desired), applied: structuredClone(this.state.node.applied), tokenConfigured: this.tokenConfigured, linkTokenConfigured: this.linkTokenConfigured }
  }
  async saveDesired(input = {}, { expectedRevision } = {}) {
    this.calls.push(['saveDesired', structuredClone(input), expectedRevision])
    const desired = this.state.node.desired
    if (expectedRevision !== undefined && Number(expectedRevision) !== desired.revision) throw fail('CONFIG_CONFLICT', '配置已被其他操作更新。', 409)
    this.state.node.desired = { ...structuredClone(input), revision: desired.revision + 1 }
    return this.nodeView()
  }
  async checkNode(options = {}) {
    this.calls.push(['checkNode', { ...options }])
    if (this.checkThrows) throw this.checkThrows
    return structuredClone(this.checkResult)
  }
  async apply(options = {}) {
    if (this.applyDelayMs) await sleep(this.applyDelayMs)
    this.calls.push(['apply', { ...options }])
    if (this.applyThrows) throw this.applyThrows
    this.state.node.applied = structuredClone(this.state.node.desired)
    return { applied: structuredClone(this.state.node.applied) }
  }
  async rotateAccessToken() {
    this.calls.push(['rotateAccessToken'])
    if (this.rotateThrows) throw this.rotateThrows
    this.accessTokenValue = 'rotated-access-token-xyz'
    return { token: this.accessTokenValue }
  }
  async getAccessToken() { this.calls.push(['getAccessToken']); return this.accessTokenValue }
  async getLinkToken() { this.calls.push(['getLinkToken']); return this.linkTokenValue }
  async rotateLinkToken() { this.calls.push(['rotateLinkToken']); return { token: 'rotated-link-token-xyz' } }
}

async function harness(t, { passphrase = PASS, withAudit = true, warnings = [], canBypassAccess = null, requirePassphrase = true } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-settings-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const nodeService = new NodeService({ rootDir: join(temp, 'node'), defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: [] } })
  await nodeService.init()
  const config = new FakeNodeConfiguration()
  const logger = { info() {}, warn(...args) { warnings.push(args.join(' ')) }, error() {} }
  const auditLog = withAudit ? new NodeAuditLog({ rootDir: join(temp, 'audit'), logger }) : null
  await auditLog?.init()
  const web = new WebTaskServer({ nodeService, getPassphrase: async () => passphrase || undefined, requirePassphrase, logger, auditLog, nodeConfiguration: config, canBypassAccess })
  await web.sync()
  t.after(() => web.stop())
  return { temp, nodeService, web, config, auditLog, warnings, base: () => `http://127.0.0.1:${web.boundPort}` }
}

async function call(base, path, { method = 'GET', body, headers = {}, cookie } = {}) {
  const response = await fetch(base + path, { method, headers: { ...headers, ...(cookie ? { cookie } : {}) }, body })
  const text = await response.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return { status: response.status, data, text, headers: response.headers }
}

function jsonCall(h, path, payload, cookie, extraHeaders = {}) {
  return call(h.base(), path, { method: 'POST', headers: { 'content-type': 'application/json', ...extraHeaders }, body: JSON.stringify(payload), cookie })
}

async function login(h, passphrase = PASS) {
  const result = await jsonCall(h, '/api/login', { passphrase })
  assert.equal(result.status, 200)
  const cookie = result.headers.get('set-cookie')?.split(';')[0] || ''
  assert.ok(cookie)
  return cookie
}

async function auditsOf(h, action) {
  await h.auditLog.drain()
  const records = await h.auditLog.readAudit({ limit: 200 })
  return records.filter(item => item.action === action).reverse()
}
async function auditDump(h) {
  await h.auditLog.drain()
  return readFile(h.auditLog.auditFile, 'utf8')
}

function localRequestBypass(req) {
  if (req?.headers?.['x-forwarded-for'] || req?.headers?.forwarded || req?.headers?.['x-real-ip']) return Promise.resolve(false)
  return Promise.resolve(String(req?.socket?.remoteAddress || '').includes('127.0.0.1'))
}

test('设置接口：未认证一律 401 且不泄漏节点信息', async t => {
  const h = await harness(t)
  const overview = await call(h.base(), '/api/settings/overview')
  assert.equal(overview.status, 401)
  assert.equal(overview.data.error.code, 'LOGIN_REQUIRED')
  assert.equal(overview.text.includes(h.config.nodeId), false)
  assert.equal(overview.text.includes('8657'), false)
  assert.equal(overview.text.includes('测试节点'), false)
  const rotate = await jsonCall(h, '/api/settings/access-token/rotate', { confirm: true })
  assert.equal(rotate.status, 401)
  const audit = await call(h.base(), '/api/settings/audit')
  assert.equal(audit.status, 401)
})

test('设置接口：概览形状且不再暴露写验证标记', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const first = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(first.status, 200)
  const view = first.data
  assert.deepEqual(view.node, { id: h.config.nodeId, name: '测试节点' })
  assert.equal(view.listener.host, '127.0.0.1')
  assert.equal(view.listener.port, h.web.boundPort)
  assert.equal(view.listener.running, true)
  assert.equal(view.listener.localUrl.includes(String(h.web.boundPort)), true)
  assert.equal(view.listener.error, null)
  assert.deepEqual(view.config, { desiredRevision: 7, appliedRevision: 7, pending: false })
  assert.equal(view.tokenConfigured, true)
  assert.equal(view.linkTokenConfigured, true)
  assert.equal('botEnabled' in view, false)
  assert.equal('writeVerificationRequired' in view, false)
  h.config.setSameBoth(applied => { applied.resources = [{ id: 'r1', kind: 'git', ceiling: [{ action: 'edit_workspace', scope: {} }] }] })
  const second = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal('writeVerificationRequired' in second.data, false)
  h.config.state.node.desired.revision = 9
  const third = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(third.data.config.pending, false)
  h.config.state.node.desired.name = '他人草稿'
  const fourth = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(fourth.data.config.pending, true)
})

test('设置接口：跨源写请求被拒，同源与缺省放行', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const evil = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie, { origin: 'http://evil.example' })
  assert.equal(evil.status, 403)
  assert.equal(evil.data.error.code, 'ORIGIN_REJECTED')
  assert.equal(h.config.callsOf('getLinkToken').length, 0)
  const crossSite = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie, { origin: h.base(), 'sec-fetch-site': 'cross-site' })
  assert.equal(crossSite.status, 403)
  const same = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie, { origin: h.base(), 'sec-fetch-site': 'same-origin' })
  assert.equal(same.status, 200)
  assert.equal(same.data.token, 'link-token-value-abc')
  const none = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie, { 'sec-fetch-site': 'none' })
  assert.equal(none.status, 200)
  const getEvil = await call(h.base(), '/api/settings/overview', { headers: { origin: 'http://evil.example' }, cookie })
  assert.equal(getEvil.status, 200)
})

test('设置接口：监听变更 202 先响应后应用且顺序正确', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.applyDelayMs = 60
  const accepted = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(accepted.status, 202)
  assert.equal(accepted.data.accepted, true)
  assert.deepEqual(accepted.data.listener, { host: '127.0.0.1', port: 9657 })
  assert.equal(h.config.callsOf('apply').length, 0)
  const saved = h.config.callsOf('saveDesired')[0]
  assert.equal(saved[2], 7)
  assert.equal(saved[1].host, '127.0.0.1')
  assert.equal(saved[1].port, 9657)
  assert.equal(h.config.callsOf('checkNode').length, 0)
  assert.equal(h.config.state.node.desired.port, 9657)
  assert.equal(h.config.state.node.desired.revision, 8)
  assert.equal(h.config.state.node.applied.port, 8657)
  await sleep(200)
  const applied = h.config.callsOf('apply')[0]
  assert.equal(applied[1].expectedRevision, 8)
  assert.equal(h.config.state.node.applied.port, 9657)
  const names = h.config.calls.map(item => item[0])
  assert.equal(names.includes('checkNode'), false)
  assert.equal(names.indexOf('saveDesired') < names.indexOf('apply'), true)
  const okAudit = (await auditsOf(h, 'listener.apply')).find(item => item.params?.ok === true)
  assert.ok(okAudit)
  assert.equal(okAudit.via, 'web')
})

test('设置接口：声明写入动作的资源不再要求监听变更勾选写入确认，也不触发自检', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.setSameBoth(applied => { applied.resources = [{ id: 'r1', kind: 'git', ceiling: [{ action: 'edit_workspace', scope: {} }] }] })
  const accepted = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(accepted.status, 202)
  assert.equal(h.config.callsOf('checkNode').length, 0)
  await sleep(80)
  assert.equal(h.config.state.node.applied.port, 9657)
  assert.equal(h.config.state.node.desired.port, 9657)
})

test('设置接口：内容未应用时监听变更被拒，仅修订号差异放行', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.state.node.desired.name = '他人草稿'
  const denied = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(denied.status, 409)
  assert.equal(denied.data.error.code, 'CONFIG_PENDING')
  assert.equal(h.config.callsOf('saveDesired').length, 0)
  assert.equal((await auditsOf(h, 'listener.change')).at(-1).params.stage, 'pending')
  h.config.state.node.desired = { revision: 9, name: '他人草稿', host: '127.0.0.1', port: 8657, resources: [] }
  h.config.state.node.applied = structuredClone(h.config.state.node.desired)
  h.config.state.node.desired.revision = 12
  const allowed = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(allowed.status, 202)
  assert.equal(h.config.callsOf('saveDesired').at(-1)[2], 12)
  await sleep(80)
  assert.equal(h.config.state.node.applied.port, 9657)
  assert.equal(h.config.callsOf('apply').at(-1)[1].expectedRevision, 13)
})

test('设置接口：自检未通过或自检报错都不拦截监听变更，保存后直接应用', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.checkResult = { ok: false, canStart: false, items: [{ severity: 'error', blocking: true, code: 'PORT_UNAVAILABLE', message: '监听地址不可用' }] }
  h.config.checkThrows = fail('WRITE_VERIFICATION_CONFIRM_REQUIRED', '自检需要写入授权', 409)
  const accepted = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(accepted.status, 202)
  assert.equal(h.config.callsOf('checkNode').length, 0, '监听变更不再触发自检')
  await sleep(120)
  assert.equal(h.config.state.node.desired.port, 9657)
  assert.equal(h.config.state.node.applied.port, 9657)
  assert.equal((await auditsOf(h, 'listener.change')).some(item => item.params?.stage === 'check'), false)
  assert.ok((await auditsOf(h, 'listener.apply')).find(item => item.params?.ok === true))
})

test('设置接口：应用失败回滚 desired 后可立即重新提交成功', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.applyThrows = fail('NODE_APPLY_FAILED', '配置未能生效，已保留原配置：监听启动失败', 409)
  const accepted = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(accepted.status, 202)
  await sleep(120)
  assert.equal(h.config.state.node.applied.port, 8657)
  assert.equal(h.config.state.node.desired.port, 8657)
  const failAudit = (await auditsOf(h, 'listener.apply')).at(-1)
  assert.equal(failAudit.params.ok, false)
  assert.equal(h.warnings.join(' ').includes('监听变更应用失败'), true)
  const pendingNow = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(pendingNow.data.config.pending, false)
  h.config.applyThrows = null
  const retry = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(retry.status, 202)
  await sleep(120)
  assert.equal(h.config.state.node.applied.port, 9657)
  assert.equal(h.config.state.node.desired.port, 9657)
})

test('设置接口：访问口令轮换清会话一次性返回且不落审计日志', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const missing = await jsonCall(h, '/api/settings/access-token/rotate', {}, cookie)
  assert.equal(missing.status, 400)
  assert.equal(missing.data.error.code, 'CONFIRM_REQUIRED')
  const strConfirm = await jsonCall(h, '/api/settings/access-token/rotate', { confirm: 'yes' }, cookie)
  assert.equal(strConfirm.status, 400)
  const rotated = await jsonCall(h, '/api/settings/access-token/rotate', { confirm: true }, cookie)
  assert.equal(rotated.status, 200)
  assert.equal(rotated.data.token, 'rotated-access-token-xyz')
  assert.match(String(rotated.headers.get('set-cookie')), /Max-Age=0/)
  assert.equal(h.config.callsOf('rotateAccessToken').length, 1)
  const stale = await call(h.base(), '/api/tasks', { cookie })
  assert.equal(stale.status, 401)
  const confirmAudit = (await auditsOf(h, 'access.token.rotate')).find(item => item.params?.stage === 'confirm')
  assert.equal(confirmAudit.params.ok, false)
  const freshCookie = await login(h)
  assert.equal((await call(h.base(), '/api/tasks', { cookie: freshCookie })).status, 200)
  const dump = await auditDump(h) + h.warnings.join(' ')
  assert.equal(rotated.text.includes('rotated-access-token-xyz'), true)
  assert.equal(dump.includes('rotated-access-token-xyz'), false)
  const okAudit = (await auditsOf(h, 'access.token.rotate')).at(-1)
  assert.equal(okAudit.params.ok, true)
})

test('设置接口：互联口令显示与轮换不碰会话', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const revealed = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie)
  assert.equal(revealed.status, 200)
  assert.equal(revealed.data.token, 'link-token-value-abc')
  h.config.linkTokenValue = undefined
  const missing = await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie)
  assert.equal(missing.status, 404)
  assert.equal(missing.data.error.code, 'LINK_TOKEN_MISSING')
  h.config.linkTokenValue = 'link-token-value-abc'
  const unconfirmed = await jsonCall(h, '/api/settings/link-token/rotate', {}, cookie)
  assert.equal(unconfirmed.status, 400)
  const rotated = await jsonCall(h, '/api/settings/link-token/rotate', { confirm: true }, cookie)
  assert.equal(rotated.status, 200)
  assert.equal(rotated.data.token, 'rotated-link-token-xyz')
  assert.equal((await call(h.base(), '/api/tasks', { cookie })).status, 200)
  const dump = await auditDump(h) + h.warnings.join(' ')
  assert.equal(dump.includes('link-token-value-abc'), false)
  assert.equal(dump.includes('rotated-link-token-xyz'), false)
})

test('设置接口：节点关联增测删透传且 linkToken 不落审计', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const seen = []
  h.nodeService.peersView = async () => [{ nodeId: 'peer-1', baseUrl: 'http://peer.invalid', online: true }]
  h.nodeService.addPeer = async (baseUrl, linkToken) => { seen.push([baseUrl, linkToken]); return { nodeId: 'peer-1', baseUrl, source: 'manual', online: true } }
  h.nodeService.testPeer = async nodeId => { seen.push(['test', nodeId]); return { nodeId, online: false, lastError: '不通' } }
  h.nodeService.removePeer = async nodeId => { seen.push(['remove', nodeId]); return { ok: true } }
  const list = await call(h.base(), '/api/settings/peers', { cookie })
  assert.equal(list.status, 200)
  assert.equal(list.data.peers[0].nodeId, 'peer-1')
  const added = await jsonCall(h, '/api/settings/peers', { baseUrl: 'http://peer.invalid', linkToken: 'peer-link-secret' }, cookie)
  assert.equal(added.status, 200)
  assert.equal(added.data.peer.nodeId, 'peer-1')
  assert.equal(seen[0][1], 'peer-link-secret')
  const tested = await jsonCall(h, '/api/settings/peers/peer-1/test', {}, cookie)
  assert.equal(tested.status, 200)
  assert.equal(tested.data.peer.online, false)
  const removed = await jsonCall(h, '/api/settings/peers/peer-1/remove', {}, cookie)
  assert.equal(removed.status, 200)
  assert.equal(removed.data.ok, true)
  h.nodeService.removePeer = async () => { throw fail('PEER_NOT_FOUND', '节点关联不存在。', 404) }
  const again = await jsonCall(h, '/api/settings/peers/peer-1/remove', {}, cookie)
  assert.equal(again.status, 404)
  assert.equal(again.data.error.code, 'PEER_NOT_FOUND')
  const dump = await auditDump(h) + h.warnings.join(' ') + added.text + tested.text
  assert.equal(dump.includes('peer-link-secret'), false)
  assert.equal((await auditsOf(h, 'peer.add')).at(-1).params.ok, true)
  assert.equal((await auditsOf(h, 'peer.remove')).at(-1).params.ok, false)
})

test('设置接口：屏蔽增删走真实服务并审计', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const added = await jsonCall(h, '/api/settings/blocks', { kind: 'ip', value: '10.1.2.3' }, cookie)
  assert.equal(added.status, 200)
  assert.deepEqual(added.data, { ok: true })
  const list = await call(h.base(), '/api/settings/blocks', { cookie })
  assert.equal(list.data.blocks.length, 1)
  assert.equal(list.data.blocks[0].value, '10.1.2.3')
  const dup = await jsonCall(h, '/api/settings/blocks', { kind: 'ip', value: '10.1.2.3' }, cookie)
  assert.equal(dup.status, 409)
  assert.equal(dup.data.error.code, 'BLOCK_ALREADY_EXISTS')
  const bad = await jsonCall(h, '/api/settings/blocks', { kind: 'bogus', value: 'x' }, cookie)
  assert.equal(bad.status, 400)
  assert.equal(bad.data.error.code, 'BLOCK_TARGET_INVALID')
  const removed = await jsonCall(h, '/api/settings/blocks/remove', { kind: 'ip', value: '10.1.2.3' }, cookie)
  assert.equal(removed.status, 200)
  const missing = await jsonCall(h, '/api/settings/blocks/remove', { kind: 'ip', value: '10.1.2.3' }, cookie)
  assert.equal(missing.status, 404)
  assert.equal(missing.data.error.code, 'BLOCK_NOT_FOUND')
  assert.equal((await auditsOf(h, 'block.add'))[0].params.value, '10.1.2.3')
  assert.equal((await auditsOf(h, 'block.add')).at(-1).params.ok, false)
  assert.equal((await auditsOf(h, 'block.remove')).at(-1).params.ok, false)
})

test('设置接口：审计分页参数校验与真实写入读取', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  for (const bad of ['0', '201', 'abc']) {
    const denied = await call(h.base(), '/api/settings/audit?limit=' + bad, { cookie })
    assert.equal(denied.status, 400)
    assert.equal(denied.data.error.code, 'AUDIT_LIMIT_INVALID')
  }
  const badOffset = await call(h.base(), '/api/settings/audit?offset=-1', { cookie })
  assert.equal(badOffset.status, 400)
  assert.equal(badOffset.data.error.code, 'AUDIT_OFFSET_INVALID')
  for (let i = 0; i < 3; i++) assert.equal((await jsonCall(h, '/api/settings/link-token/reveal', {}, cookie)).status, 200)
  await h.auditLog.drain()
  const direct = await h.auditLog.readAudit({ limit: 200 })
  assert.equal(direct.length, 3)
  assert.deepEqual([...new Set(direct.map(item => item.action))], ['link.token.reveal'])
  const paged = await call(h.base(), '/api/settings/audit?limit=2&offset=1', { cookie })
  assert.equal(paged.status, 200)
  assert.deepEqual(paged.data.records, direct.slice(1, 3))
  const rest = await call(h.base(), '/api/settings/audit?limit=2&offset=3', { cookie })
  assert.deepEqual(rest.data.records, [])
  const unknown = await call(h.base(), '/api/settings/nope', { cookie })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.data.error.code, 'SETTINGS_ROUTE_NOT_FOUND')
})

test('设置接口：无 auditLog 时审计接口 503', async t => {
  const h = await harness(t, { withAudit: false })
  const cookie = await login(h)
  const denied = await call(h.base(), '/api/settings/audit', { cookie })
  assert.equal(denied.status, 503)
  assert.equal(denied.data.error.code, 'AUDIT_UNAVAILABLE')
  const overview = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(overview.status, 200)
})

test('设置接口：未注入 nodeConfiguration 时行为不变且请求体超限不影响服务', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const big = await call(h.base(), '/api/settings/listener', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: '127.0.0.1', port: 'x'.repeat(1024 * 1024) }), cookie })
  assert.equal(big.status, 413)
  assert.equal(big.data.error.code, 'BODY_TOO_LARGE')
  const ok = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(ok.status, 200)
  const plain = new WebTaskServer({ nodeService: h.nodeService, getPassphrase: async () => PASS, requirePassphrase: true, logger: { info() {}, warn() {}, error() {} } })
  await plain.sync()
  t.after(() => plain.stop())
  const plainBase = `http://127.0.0.1:${plain.boundPort}`
  const leaked = await fetch(plainBase + '/api/settings/overview')
  assert.equal(leaked.status, 404)
  const plainLogin = await fetch(plainBase + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: PASS }) })
  const plainCookie = plainLogin.headers.get('set-cookie')?.split(';')[0] || ''
  const tasks = await fetch(plainBase + '/api/tasks', { headers: { cookie: plainCookie } })
  assert.equal(tasks.status, 200)
})

test('设置接口：本机直连免访问口令，转发头与外部请求仍需会话或 Bearer', async t => {
  const h = await harness(t, { canBypassAccess: localRequestBypass })
  const anon = await call(h.base(), '/api/settings/overview')
  assert.equal(anon.status, 200)
  assert.equal(anon.data.node.id, h.config.nodeId)
  const anonReveal = await call(h.base(), '/api/settings/link-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(anonReveal.status, 200)
  assert.equal(anonReveal.data.token, 'link-token-value-abc')
  const anonAccessReveal = await call(h.base(), '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(anonAccessReveal.status, 200)
  assert.equal(anonAccessReveal.data.token, 'current-access-token-value')
  const anonListener = await call(h.base(), '/api/settings/listener', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"host":"127.0.0.1","port":9657}' })
  assert.equal(anonListener.status, 202)
  await sleep(120)
  assert.equal(h.config.callsOf('saveDesired').length, 1)
  const forwarded = await call(h.base(), '/api/settings/overview', { headers: { 'x-forwarded-for': '127.0.0.1' } })
  assert.equal(forwarded.status, 401)
  assert.equal(forwarded.data.error.code, 'LOGIN_REQUIRED')
  const realIp = await call(h.base(), '/api/settings/listener', { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': '127.0.0.1' }, body: '{"host":"127.0.0.1","port":9658}' })
  assert.equal(realIp.status, 401)
  assert.equal(h.config.callsOf('saveDesired').length, 1)
  const crossOriginWrite = await call(h.base(), '/api/settings/access-token/rotate', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: '{"confirm":true}' })
  assert.equal(crossOriginWrite.status, 403)
  assert.equal(crossOriginWrite.data.error.code, 'ORIGIN_REJECTED')
  assert.equal(h.config.callsOf('rotateAccessToken').length, 0)
  const wrongBearer = await call(h.base(), '/api/settings/overview', { headers: { authorization: 'Bearer wrong-passphrase', 'x-forwarded-for': '10.0.0.8' } })
  assert.equal(wrongBearer.status, 401)
  const cookie = await login(h)
  assert.equal((await call(h.base(), '/api/settings/overview', { cookie })).status, 200)
  const bearerOk = await call(h.base(), '/api/settings/overview', { headers: { authorization: 'Bearer ' + PASS, 'x-forwarded-for': '10.0.0.8' } })
  assert.equal(bearerOk.status, 200)
})

test('设置接口：本机判定异常时回退口令鉴权，不放宽外部访问', async t => {
  const h = await harness(t, { canBypassAccess: async () => { throw new Error('本机判定失败') } })
  const anon = await call(h.base(), '/api/settings/overview')
  assert.equal(anon.status, 401)
  const bearer = await call(h.base(), '/api/settings/overview', { headers: { authorization: 'Bearer ' + PASS } })
  assert.equal(bearer.status, 200)
})

test('设置接口：访问口令显示接口返回当前口令且不落审计与日志', async t => {
  const h = await harness(t)
  const anon = await call(h.base(), '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(anon.status, 401)
  assert.equal(h.config.callsOf('getAccessToken').length, 0)
  const cookie = await login(h)
  const evil = await jsonCall(h, '/api/settings/access-token/reveal', {}, cookie, { origin: 'http://evil.example' })
  assert.equal(evil.status, 403)
  assert.equal(evil.data.error.code, 'ORIGIN_REJECTED')
  const wrongBearer = await call(h.base(), '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-passphrase' }, body: '{}' })
  assert.equal(wrongBearer.status, 401)
  const revealed = await jsonCall(h, '/api/settings/access-token/reveal', {}, cookie)
  assert.equal(revealed.status, 200)
  assert.equal(revealed.data.token, 'current-access-token-value')
  assert.equal(String(revealed.headers.get('cache-control')), 'no-store')
  const viaGet = await call(h.base(), '/api/settings/access-token/reveal', { cookie })
  assert.equal(viaGet.status, 404)
  assert.equal(viaGet.data.error.code, 'SETTINGS_ROUTE_NOT_FOUND')
  assert.deepEqual((await auditsOf(h, 'access.token.reveal')).at(-1).params, { ok: true })
  const overview = await call(h.base(), '/api/settings/overview', { cookie })
  assert.equal(JSON.stringify(overview.data).includes('current-access-token-value'), false)
  h.config.accessTokenValue = ''
  const missing = await jsonCall(h, '/api/settings/access-token/reveal', {}, cookie)
  assert.equal(missing.status, 404)
  assert.equal(missing.data.error.code, 'ACCESS_TOKEN_MISSING')
  assert.deepEqual((await auditsOf(h, 'access.token.reveal')).at(-1).params.ok, false)
  h.config.accessTokenValue = 'current-access-token-value'
  const rotated = await jsonCall(h, '/api/settings/access-token/rotate', { confirm: true }, cookie)
  assert.equal(rotated.status, 200)
  const fresh = await login(h)
  const afterRotate = await jsonCall(h, '/api/settings/access-token/reveal', {}, fresh)
  assert.equal(afterRotate.status, 200)
  assert.equal(afterRotate.data.token, 'rotated-access-token-xyz')
  const dump = await auditDump(h) + h.warnings.join(' ')
  assert.equal(dump.includes('current-access-token-value'), false)
  assert.equal(dump.includes('rotated-access-token-xyz'), false)
})

test('设置接口：公开模式（无口令）也不放行设置写接口', async t => {
  const h = await harness(t, { passphrase: '', requirePassphrase: false })
  const anon = await call(h.base(), '/api/settings/overview')
  assert.equal(anon.status, 401)
})

test('设置接口：真实本机判定下免口令访问设置接口并能取回轮换后的新口令', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-settings-local-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const secrets = new Map()
  const secretStore = { get: async ref => secrets.get(ref), set: async (ref, value) => { secrets.set(ref, value) }, remove: async ref => { secrets.delete(ref) } }
  const config = new NodeConfiguration({ rootDir: temp, nodeId: 'node-local', secretStore, modelCatalog: async () => ({ defaultSelection: { provider: 'p', model: 'm' }, models: [] }) })
  await config.init()
  const warnings = []
  const logger = { info() {}, warn(...args) { warnings.push(args.join(' ')) }, error() {} }
  const nodeService = new NodeService({ rootDir: join(temp, 'node'), defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: [] } })
  await nodeService.init()
  const auditLog = new NodeAuditLog({ rootDir: join(temp, 'audit'), logger })
  await auditLog.init()
  const web = new WebTaskServer({ nodeService, getPassphrase: () => config.getAccessToken(), requirePassphrase: true, logger, auditLog, nodeConfiguration: config, canBypassAccess: req => config.isLocalRequestAllowed(req) })
  await web.sync()
  t.after(() => web.stop())
  const base = `http://127.0.0.1:${web.boundPort}`
  const stored = await config.getAccessToken()
  assert.ok(stored.length >= 40)
  const overview = await call(base, '/api/settings/overview')
  assert.equal(overview.status, 200)
  const revealed = await call(base, '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(revealed.status, 200)
  assert.equal(revealed.data.token, stored)
  const forwarded = await call(base, '/api/settings/overview', { headers: { 'x-forwarded-for': '127.0.0.1' } })
  assert.equal(forwarded.status, 401)
  const foreignOrigin = await call(base, '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: '{}' })
  assert.equal(foreignOrigin.status, 401)
  const rotated = await call(base, '/api/settings/access-token/rotate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"confirm":true}' })
  assert.equal(rotated.status, 200)
  assert.equal(rotated.data.token, await config.getAccessToken())
  const afterRotate = await call(base, '/api/settings/access-token/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(afterRotate.status, 200)
  assert.equal(afterRotate.data.token, rotated.data.token)
  const dump = await readFile(auditLog.auditFile, 'utf8') + warnings.join(' ') + JSON.stringify((await call(base, '/api/settings/overview')).data)
  assert.equal(dump.includes(stored), false)
  assert.equal(dump.includes(rotated.data.token), false)
})

test('设置接口：保存后他人并发保存则取消且不回滚他人草稿', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const originalSave = h.config.saveDesired.bind(h.config)
  let hijacked = false
  h.config.saveDesired = async (input, options) => {
    const result = await originalSave(input, options)
    if (!hijacked) {
      hijacked = true
      h.config.state.node.desired = { revision: h.config.state.node.desired.revision + 1, name: '他人并发草稿', host: '127.0.0.1', port: 8657, resources: [] }
    }
    return result
  }
  const failed = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(failed.status, 409)
  assert.equal(failed.data.error.code, 'CONFIG_CONFLICT')
  assert.equal(h.config.callsOf('saveDesired').length, 1)
  assert.equal(h.config.callsOf('apply').length, 0)
  assert.equal(h.config.state.node.desired.name, '他人并发草稿')
  assert.equal((await auditsOf(h, 'listener.change')).at(-1).params.stage, 'conflict')
})

test('设置接口：应用时修订冲突不回滚不覆盖，审计记 conflict', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  h.config.applyThrows = fail('CONFIG_CONFLICT', '配置已被更新，请重新检查后再应用。', 409)
  const accepted = await jsonCall(h, '/api/settings/listener', { host: '127.0.0.1', port: 9657 }, cookie)
  assert.equal(accepted.status, 202)
  await sleep(120)
  assert.equal(h.config.state.node.desired.port, 9657)
  assert.equal(h.config.state.node.applied.port, 8657)
  assert.equal(h.config.callsOf('saveDesired').length, 1)
  const conflictAudit = (await auditsOf(h, 'listener.apply')).at(-1)
  assert.equal(conflictAudit.params.ok, false)
  assert.equal(conflictAudit.params.stage, 'conflict')
})

test('自动化与 Bot 接口已删除：设置路由返回 404', async t => {
  const h = await harness(t)
  const cookie = await login(h)
  const list = await call(h.base(), '/api/settings/automations', { cookie })
  assert.equal(list.status, 404)
  assert.equal(list.data.error.code, 'SETTINGS_ROUTE_NOT_FOUND')
  const action = await jsonCall(h, '/api/settings/automations/auto-1/action', { action: 'run' }, cookie)
  assert.equal(action.status, 404)
  assert.equal(action.data.error.code, 'SETTINGS_ROUTE_NOT_FOUND')
})
