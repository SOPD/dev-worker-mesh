import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const SETTINGS_IDS = [
  'login-view', 'login-form', 'passphrase', 'login-button', 'login-error', 'connection-state', 'connection-text', 'global-message',
  'logout-button', 'overview-refresh', 'main-panels', 'overview-section', 'overview-body',
  'listener-info', 'listener-host', 'listener-port', 'listener-submit', 'listener-error',
  'listener-confirm', 'listener-confirm-text', 'listener-confirm-ok', 'listener-confirm-cancel', 'listener-switched', 'listener-switched-body',
  'token-section', 'token-status', 'token-rotate', 'token-reveal', 'token-confirm', 'token-confirm-ok', 'token-confirm-cancel',
  'token-banner', 'token-banner-hint', 'token-value', 'token-copy', 'token-hide', 'token-back',
  'link-section', 'link-status', 'link-reveal', 'link-rotate', 'link-confirm', 'link-confirm-ok', 'link-confirm-cancel', 'link-result', 'link-value', 'link-copy', 'link-hide',
  'peers-section', 'peers-list', 'peers-empty', 'peer-error', 'peer-baseurl', 'peer-linktoken', 'peer-add',
  'blocks-section', 'blocks-list', 'blocks-empty', 'block-error', 'block-kind', 'block-value', 'block-add',
  'audit-section', 'audit-list', 'audit-empty', 'audit-more',
]
const INITIAL_HIDDEN = ['token-banner', 'token-back', 'login-view', 'login-error', 'app-view', 'global-message', 'listener-error', 'listener-confirm', 'listener-switched', 'token-confirm', 'link-confirm', 'link-result', 'peers-empty', 'peer-error', 'blocks-empty', 'block-error', 'audit-empty', 'audit-more']

const html = await readFile(new URL('../lib/web/settings.html', import.meta.url), 'utf8')
const script = await readFile(new URL('../lib/web/settings.js', import.meta.url), 'utf8')

class FakeNode {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = doc
    this.childNodes = []
    this.parentNode = null
    this.listeners = new Map()
    this.attributes = new Map()
    this.className = ''
    this.hidden = false
    this.textContent = ''
    this.value = ''
    this.disabled = false
    this.id = ''
  }
  get classList() {
    const self = this
    return {
      contains(name) { return String(self.className).split(/\s+/).includes(name) },
      add(...names) {
        const classes = new Set(String(self.className).split(/\s+/).filter(Boolean))
        names.forEach(name => classes.add(name))
        self.className = [...classes].join(' ')
      },
      remove(...names) {
        const removed = new Set(names)
        self.className = String(self.className).split(/\s+/).filter(name => name && !removed.has(name)).join(' ')
      },
    }
  }
  get firstChild() { return this.childNodes[0] || null }
  appendChild(node) { this.childNodes.push(node); node.parentNode = this; return node }
  removeChild(node) {
    const index = this.childNodes.indexOf(node)
    if (index >= 0) this.childNodes.splice(index, 1)
    node.parentNode = null
    return node
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  removeAttribute(name) { this.attributes.delete(name) }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
  }
}

function jsonResponse(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data }
}

async function settle() {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 10; j++) await Promise.resolve()
    await new Promise(resolve => setImmediate(resolve))
  }
}

function fire(node, type, extra = {}) {
  const chain = []
  let current = node
  while (current) { chain.push(current); current = current.parentNode }
  const event = { preventDefault() {}, stopPropagation() {}, target: node, ...extra }
  const pending = []
  for (const holder of chain) {
    for (const listener of holder.listeners.get(type) || []) pending.push(listener(event))
  }
  return Promise.all(pending)
}

function findByClass(node, className) {
  if (String(node.className || '').split(/\s+/).includes(className)) return node
  for (const child of node.childNodes || []) {
    const match = findByClass(child, className)
    if (match) return match
  }
  return null
}

function findAllByClass(node, className, out = []) {
  if (String(node.className || '').split(/\s+/).includes(className)) out.push(node)
  for (const child of node.childNodes || []) findAllByClass(child, className, out)
  return out
}

function findButtonByLabel(node, label) {
  const nodes = []
  const visit = current => {
    if (current.tagName === 'BUTTON' || /btn/.test(String(current.className || ''))) nodes.push(current)
    for (const child of current.childNodes || []) visit(child)
  }
  visit(node)
  return nodes.find(item => item.textContent === label) || null
}

function textOf(node) {
  let out = ''
  const visit = current => {
    out += current.textContent || ''
    for (const child of current.childNodes || []) visit(child)
  }
  visit(node)
  return out
}

const NOW = '2026-12-24T08:00:00.000Z'
const NODE_ID = '11111111-1111-4111-8111-111111111111'
const PEER_ID = '22222222-2222-4222-8222-222222222222'
const TASK_ID = '44444444-4444-4444-8444-444444444444'
function overviewData(extra = {}) {
  return {
    node: { id: NODE_ID, name: '测试节点' },
    listener: { host: '0.0.0.0', port: '4780', running: true, urls: ['http://192.168.1.5:4780'], localUrl: 'http://127.0.0.1:4780', error: null },
    config: { desiredRevision: 5, appliedRevision: 5, pending: false },
    tokenConfigured: true,
    linkTokenConfigured: true,
    ...extra,
  }
}
async function createPage({ authenticated = false, overview = overviewData(), routes = [], peers = [], blocks = [], auditRecords = [] } = {}) {
  const document = { hidden: false, activeElement: null }
  const elements = new Map()
  for (const id of [...SETTINGS_IDS, 'app-view']) {
    const node = new FakeNode(id.endsWith('-form') ? 'form' : 'div', document)
    node.id = id
    node.hidden = INITIAL_HIDDEN.includes(id)
    elements.set(id, node)
  }
  const createdTags = []
  document.getElementById = id => elements.get(id) || null
  document.createElement = tag => { createdTags.push(tag); return new FakeNode(tag, document) }
  const window = {
    listeners: new Map(),
    timeouts: [],
    location: { hostname: 'node.test' },
    addEventListener(type, listener) {
      if (!window.listeners.has(type)) window.listeners.set(type, [])
      window.listeners.get(type).push(listener)
    },
    setTimeout(fn, ms) { const timer = { fn, ms }; window.timeouts.push(timer); return timer },
    clearTimeout() {},
  }
  const calls = []
  const state = { overview, peers: [...peers], blocks: [...blocks], auditRecords: [...auditRecords] }
  const table = [
    ...routes,
    { method: 'GET', path: /^\/api\/status$/, handler: () => ({ data: { authenticated } }) },
    { method: 'POST', path: /^\/api\/login$/, handler: () => ({ data: { ok: true } }) },
    { method: 'POST', path: /^\/api\/logout$/, handler: () => ({ data: { ok: true } }) },
    { method: 'POST', path: /^\/api\/settings\/listener$/, handler: ({ body }) => { const p = JSON.parse(body); return { status: 202, data: { accepted: true, listener: { host: p.host, port: String(p.port) } } } } },
    { method: 'POST', path: /^\/api\/settings\/access-token\/rotate$/, handler: () => ({ data: { token: 'DEFAULT-ACCESS-TOKEN' } }) },
    { method: 'POST', path: /^\/api\/settings\/access-token\/reveal$/, handler: () => ({ data: { token: 'DEFAULT-ACCESS-TOKEN' } }) },
    { method: 'POST', path: /^\/api\/settings\/link-token\/reveal$/, handler: () => ({ data: { token: 'DEFAULT-LINK-TOKEN' } }) },
    { method: 'POST', path: /^\/api\/settings\/link-token\/rotate$/, handler: () => ({ data: { token: 'ROTATED-LINK-TOKEN' } }) },
    { method: 'POST', path: /^\/api\/settings\/peers$/, handler: () => ({ data: { peer: { nodeId: PEER_ID } } }) },
    { method: 'POST', path: /^\/api\/settings\/peers\/[0-9a-f-]+\/test$/, handler: () => ({ data: { peer: { nodeId: PEER_ID, online: true } } }) },
    { method: 'POST', path: /^\/api\/settings\/peers\/[0-9a-f-]+\/remove$/, handler: () => ({ data: { ok: true } }) },
    { method: 'POST', path: /^\/api\/settings\/blocks\/remove$/, handler: () => ({ data: { ok: true } }) },
    { method: 'POST', path: /^\/api\/settings\/blocks$/, handler: () => ({ data: { ok: true } }) },
    { method: 'GET', path: /^\/api\/settings\/overview$/, handler: () => ({ data: state.overview }) },
    { method: 'GET', path: /^\/api\/settings\/peers$/, handler: () => ({ data: { peers: state.peers } }) },
    { method: 'GET', path: /^\/api\/settings\/blocks$/, handler: () => ({ data: { blocks: state.blocks } }) },
    { method: 'GET', path: /^\/api\/settings\/audit$/, handler: ({ query }) => {
      const offset = Number(new URLSearchParams(query).get('offset') || 0)
      return { data: { records: state.auditRecords.slice(offset, offset + 100) } }
    } },
  ]
  async function fetchImpl(path, options) {
    const opts = options || {}
    const method = opts.method || 'GET'
    calls.push({ path: String(path), method, body: opts.body, headers: opts.headers, credentials: opts.credentials })
    const route = String(path).split('?')[0]
    const query = String(path).includes('?') ? String(path).split('?')[1] : ''
    for (const entry of table) {
      if (entry.method !== method || !entry.path.test(route)) continue
      const result = await entry.handler({ query, body: opts.body })
      return jsonResponse(result.status || 200, result.data)
    }
    return jsonResponse(404, { error: { code: 'NO_STUB', message: '未注册的请求：' + method + ' ' + route } })
  }
  runInNewContext(script, { window, document, fetch: fetchImpl }, { filename: 'settings.js' })
  await settle()
  return { document, window, elements, calls, createdTags, state }
}

function loginThrough(page) {
  page.elements.get('passphrase').value = 'test-passphrase-123'
  return fire(page.elements.get('login-form'), 'submit').then(settle)
}

function bodyOf(call) { return call && call.body ? JSON.parse(call.body) : null }

test('设置页壳：无内联脚本与内联样式，独立引用三件套，口令输入为密码框', () => {
  assert.match(html, /<link rel="stylesheet" href="\/settings\.css">/)
  assert.match(html, /<script src="\/settings\.js" defer><\/script>/)
  assert.equal(html.includes('<style'), false)
  assert.equal(/<script(?![^>]*src=)/.test(html), false, '无内联脚本')
  assert.equal(html.includes('onclick'), false)
  assert.equal(html.includes(' style="'), false)
  assert.equal(html.includes('test-passphrase-123'), false, '不内置口令')
  assert.match(html, /<input id="passphrase" type="password"/)
  assert.match(html, /<input id="peer-linktoken" type="password"/)
  assert.match(html, /href="\/tasks"/)
  assert.equal(html.includes('href="/bot"'), false, '设置页不再链接已删除的 Bot 页')
  assert.equal(html.split('href="/settings"').length - 1, 0, '本页不链自己')
})

test('未登录只暴露登录视图；登录成功后加载概览、关联、屏蔽与审计', async () => {
  const page = await createPage({ authenticated: false })
  assert.equal(page.elements.get('login-view').hidden, false)
  assert.equal(page.elements.get('app-view').hidden, true)
  await loginThrough(page)
  const loginCall = page.calls.find(call => call.path === '/api/login')
  assert.equal(loginCall.method, 'POST')
  assert.equal(loginCall.credentials, 'same-origin')
  assert.deepEqual(bodyOf(loginCall), { passphrase: 'test-passphrase-123' })
  assert.equal(page.elements.get('passphrase').value, '', '登录后清空口令输入')
  assert.equal(page.elements.get('login-view').hidden, true)
  assert.equal(page.elements.get('app-view').hidden, false)
  for (const path of ['/api/settings/overview', '/api/settings/peers', '/api/settings/blocks', '/api/settings/audit?limit=100&offset=0']) {
    assert.ok(page.calls.some(call => call.path === path), '登录后请求：' + path)
  }
})

test('登录失败展示错误且停留登录视图', async () => {
  const page = await createPage({ authenticated: false, routes: [
    { method: 'POST', path: /^\/api\/login$/, handler: () => ({ status: 401, data: { error: { code: 'PASSPHRASE_INVALID', message: '访问口令不正确' } } }) },
  ] })
  await loginThrough(page)
  assert.equal(page.elements.get('login-view').hidden, false)
  assert.equal(textOf(page.elements.get('login-error')).includes('访问口令不正确'), true)
  assert.equal(page.elements.get('passphrase').value, '')
})

test('概览渲染监听状态与未应用配置提示；页面不再提供写入验证勾选', async () => {
  const page = await createPage({ authenticated: true, overview: overviewData({ config: { desiredRevision: 6, appliedRevision: 5, pending: true } }) })
  const overview = textOf(page.elements.get('overview-body'))
  assert.equal(overview.includes('测试节点'), true)
  assert.equal(overview.includes('监听运行中'), true)
  assert.equal(overview.includes('存在未应用的配置变更'), true)
  assert.equal(page.elements.get('listener-host').value, '0.0.0.0', '监听地址预填 applied 值')
  assert.equal(page.elements.get('listener-port').value, '4780')
  assert.equal(html.includes('listener-writeauth'), false, '页面壳不再包含写入验证勾选框')
  assert.equal(html.includes('允许资源写入验证'), false, '监听变更不再要求写入验证授权')
  assert.equal(script.includes('writeVerificationRequired'), false, '设置页不消费 writeVerificationRequired')
  assert.equal(script.includes('confirmWriteActions'), false, '设置页不再发送 confirmWriteActions')
})
test('监听切换：确认列出后果后直接应用；提交体仅 host/port；202 切换视图并停止请求', async () => {
  const posted = []
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/listener$/, handler: ({ body }) => {
      posted.push(JSON.parse(body))
      return { status: 202, data: { accepted: true, listener: { host: '0.0.0.0', port: '8080' } } }
    } },
  ] })
  page.elements.get('listener-host').value = '0.0.0.0'
  page.elements.get('listener-port').value = '8080'
  await fire(page.elements.get('listener-submit'), 'click')
  assert.equal(page.elements.get('listener-confirm').hidden, false, '点击后先页内确认')
  const confirmText = textOf(page.elements.get('listener-confirm-text'))
  assert.equal(confirmText.includes('会话立即失效'), true, '确认列出后果')
  assert.equal(confirmText.includes('写入验证'), false, '确认文案不再提写入验证或自检前置')
  await fire(page.elements.get('listener-confirm-ok'), 'click')
  await settle()
  assert.equal(posted.length, 1, '确认一次即直接应用，不再因缺勾选被拒后重试')
  assert.deepEqual(posted[0], { host: '0.0.0.0', port: 8080 }, '提交体仅 host/port，不含 confirmWriteActions')
  assert.equal(page.elements.get('listener-switched').hidden, false, '202 后显示切换提示')
  assert.equal(page.elements.get('main-panels').hidden, true, '202 后隐藏操作区')
  const links = findAllByClass(page.elements.get('listener-switched-body'), 'switched-link')
  assert.equal(links.length, 1)
  assert.equal(links[0].href, 'http://node.test:8080/settings', '通配监听用当前 hostname 计算新地址')
  const before = page.calls.length
  await fire(page.elements.get('overview-refresh'), 'click')
  await settle()
  assert.equal(page.calls.length, before, '202 之后不再发起任何请求')
})
test('监听切换：存在未应用配置时提示先处理', async () => {
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/listener$/, handler: () => ({ status: 409, data: { error: { code: 'CONFIG_PENDING', message: '存在未应用的配置' } } }) },
  ] })
  page.elements.get('listener-host').value = '0.0.0.0'
  page.elements.get('listener-port').value = '8080'
  await fire(page.elements.get('listener-submit'), 'click')
  await fire(page.elements.get('listener-confirm-ok'), 'click')
  await settle()
  assert.equal(textOf(page.elements.get('listener-error')).includes('未应用的配置变更'), true)
  assert.equal(page.elements.get('listener-switched').hidden, true)
})

test('访问口令轮换：新口令显示在常驻区域，后续 401 与刷新不清空，主动返回登录才清空', async () => {
  let rotated = false
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/access-token\/rotate$/, handler: ({ body }) => {
      assert.deepEqual(JSON.parse(body), { confirm: true })
      rotated = true
      return { data: { token: 'NEW-TOKEN-91827364' } }
    } },
    { method: 'GET', path: /^\/api\/settings\/overview$/, handler: () => rotated
      ? { status: 401, data: { error: { code: 'LOGIN_REQUIRED', message: '请先输入访问口令登录。' } } }
      : { data: overviewData() } },
  ] })
  await fire(page.elements.get('token-rotate'), 'click')
  assert.equal(page.elements.get('token-confirm').hidden, false, '轮换先确认')
  await fire(page.elements.get('token-confirm-ok'), 'click')
  await settle()
  assert.equal(page.elements.get('token-banner').hidden, false, '轮换后新口令常驻可见')
  assert.equal(page.elements.get('token-value').textContent, 'NEW-TOKEN-91827364')
  assert.equal(page.elements.get('token-back').hidden, false, '轮换后提供前往登录')
  assert.equal(textOf(page.elements.get('global-message')).includes('所有网页会话'), true)
  await fire(page.elements.get('overview-refresh'), 'click')
  await settle()
  assert.equal(page.elements.get('login-view').hidden, false, '会话失效后回到登录视图')
  assert.equal(page.elements.get('token-banner').hidden, false, '401 与刷新流程不清空已展示的新口令')
  assert.equal(page.elements.get('token-value').textContent, 'NEW-TOKEN-91827364')
  assert.equal(page.calls.some(call => String(call.path).includes('NEW-TOKEN') || String(call.body || '').includes('NEW-TOKEN')), false, 'token 不进入后续请求')
  await fire(page.elements.get('token-back'), 'click')
  assert.equal(page.elements.get('token-value').textContent, '', '主动返回登录时清空 token 展示')
  assert.equal(page.elements.get('token-banner').hidden, true)
})

test('访问口令显示：reveal 按钮取回口令到常驻区域，隐藏即清空，不使用前端存储', async () => {
  assert.equal(/localStorage|sessionStorage/.test(script), false, '设置页不使用浏览器存储')
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/access-token\/reveal$/, handler: ({ body }) => {
      assert.deepEqual(JSON.parse(body), {})
      return { data: { token: 'CURRENT-TOKEN-441122' } }
    } },
  ] })
  assert.equal(page.elements.get('token-banner').hidden, true, '未显示时常驻区域隐藏')
  await fire(page.elements.get('token-reveal'), 'click')
  await settle()
  const revealCall = page.calls.find(call => call.path === '/api/settings/access-token/reveal')
  assert.equal(revealCall.method, 'POST')
  assert.equal(revealCall.credentials, 'same-origin')
  assert.equal(page.elements.get('token-banner').hidden, false)
  assert.equal(page.elements.get('token-value').textContent, 'CURRENT-TOKEN-441122')
  assert.equal(page.elements.get('token-back').hidden, true, '显示模式不提供前往登录')
  await fire(page.elements.get('token-hide'), 'click')
  assert.equal(page.elements.get('token-value').textContent, '')
  assert.equal(page.elements.get('token-banner').hidden, true)
})

test('访问口令显示：reveal 被拒时展示错误且区域保持隐藏', async () => {
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/access-token\/reveal$/, handler: () => ({ status: 404, data: { error: { code: 'ACCESS_TOKEN_MISSING', message: '当前没有可显示的访问口令。' } } }) },
  ] })
  await fire(page.elements.get('token-reveal'), 'click')
  await settle()
  assert.equal(page.elements.get('token-banner').hidden, true)
  assert.equal(page.elements.get('token-value').textContent, '')
  assert.equal(textOf(page.elements.get('global-message')).includes('没有可显示的访问口令'), true)
})

test('登出清空已展示的访问口令与互联口令', async () => {
  const page = await createPage({ authenticated: true })
  await fire(page.elements.get('token-reveal'), 'click')
  await fire(page.elements.get('link-reveal'), 'click')
  await settle()
  assert.equal(page.elements.get('token-value').textContent, 'DEFAULT-ACCESS-TOKEN')
  assert.equal(page.elements.get('link-value').textContent, 'DEFAULT-LINK-TOKEN')
  await fire(page.elements.get('logout-button'), 'click')
  await settle()
  assert.equal(page.elements.get('token-value').textContent, '')
  assert.equal(page.elements.get('token-banner').hidden, true)
  assert.equal(page.elements.get('link-value').textContent, '')
  assert.equal(page.elements.get('link-result').hidden, true)
  assert.equal(page.elements.get('login-view').hidden, false)
})

test('互联口令：显示与轮换都只在一次性区域出现，隐藏即清空', async () => {
  let rotate = false
  const page = await createPage({ authenticated: true, routes: [
    { method: 'POST', path: /^\/api\/settings\/link-token\/reveal$/, handler: () => ({ data: { token: 'LINK-AAA' } }) },
    { method: 'POST', path: /^\/api\/settings\/link-token\/rotate$/, handler: ({ body }) => {
      assert.deepEqual(JSON.parse(body), { confirm: true })
      rotate = true
      return { data: { token: 'LINK-BBB' } }
    } },
  ] })
  await fire(page.elements.get('link-reveal'), 'click')
  await settle()
  assert.equal(page.elements.get('link-result').hidden, false)
  assert.equal(page.elements.get('link-value').textContent, 'LINK-AAA')
  await fire(page.elements.get('link-hide'), 'click')
  assert.equal(page.elements.get('link-value').textContent, '')
  assert.equal(page.elements.get('link-result').hidden, true)
  await fire(page.elements.get('link-rotate'), 'click')
  assert.equal(page.elements.get('link-confirm').hidden, false, '轮换先确认')
  assert.equal(html.includes('不会删除已有节点关联'), true, '确认区文案说明关联不受影响')
  await fire(page.elements.get('link-confirm-ok'), 'click')
  await settle()
  assert.equal(rotate, true)
  assert.equal(page.elements.get('link-value').textContent, 'LINK-BBB')
})
test('节点关联：列表渲染、测试与两步移除、添加校验并始终清空口令输入', async () => {
  const page = await createPage({ authenticated: true, peers: [{
    nodeId: PEER_ID, baseUrl: 'http://192.168.1.20:4780', source: 'manual', online: true,
    credentialConfigured: true, discovery: { name: '对端节点' }, discoveryError: null, lastError: null,
  }] })
  const list = page.elements.get('peers-list')
  const listText = textOf(list)
  assert.equal(listText.includes('对端节点'), true)
  assert.equal(listText.includes('在线'), true)
  assert.equal(listText.includes('手动关联'), true)
  assert.equal(listText.includes('http://192.168.1.20:4780'), true)
  await fire(findButtonByLabel(list, '测试'), 'click')
  await settle()
  assert.ok(page.calls.some(call => call.method === 'POST' && call.path === '/api/settings/peers/' + PEER_ID + '/test'))
  const remove = findButtonByLabel(page.elements.get('peers-list'), '移除')
  await fire(remove, 'click')
  await settle()
  assert.equal(page.calls.some(call => call.method === 'POST' && call.path.endsWith('/remove')), false, '第一次点击只进入确认态')
  await fire(findButtonByLabel(page.elements.get('peers-list'), '确认移除？'), 'click')
  await settle()
  assert.ok(page.calls.some(call => call.method === 'POST' && call.path === '/api/settings/peers/' + PEER_ID + '/remove'))
  page.elements.get('peer-baseurl').value = '192.168.1.20'
  page.elements.get('peer-linktoken').value = 'secret-link'
  await fire(page.elements.get('peer-add'), 'click')
  await settle()
  assert.equal(page.calls.some(call => call.method === 'POST' && call.path === '/api/settings/peers'), false, '非法地址不发请求')
  assert.equal(textOf(page.elements.get('peer-error')).includes('http://'), true)
  assert.equal(page.elements.get('peer-linktoken').value, '', '口令输入无论成败都清空')
  page.elements.get('peer-baseurl').value = 'http://192.168.1.30:4780'
  page.elements.get('peer-linktoken').value = 'secret-link'
  await fire(page.elements.get('peer-add'), 'click')
  await settle()
  assert.ok(page.calls.some(call => call.method === 'POST' && call.path === '/api/settings/peers' && JSON.parse(call.body).baseUrl === 'http://192.168.1.30:4780'))
  assert.equal(page.elements.get('peer-linktoken').value, '', '提交后清空口令')
  assert.equal(page.elements.get('peer-baseurl').value, '', '成功后清空地址')
})

test('屏蔽列表：渲染 kind 与值、添加带 kind、两步解除', async () => {
  const postedAdd = []
  const page = await createPage({ authenticated: true, blocks: [{ kind: 'ip', value: '10.0.0.9', createdAt: NOW }], routes: [
    { method: 'POST', path: /^\/api\/settings\/blocks$/, handler: ({ body }) => { postedAdd.push(JSON.parse(body)); return { data: { ok: true } } } },
  ] })
  const listText = textOf(page.elements.get('blocks-list'))
  assert.equal(listText.includes('IP 地址'), true)
  assert.equal(listText.includes('10.0.0.9'), true)
  page.elements.get('block-kind').value = 'nodeId'
  page.elements.get('block-value').value = '66666666-6666-4666-8666-666666666666'
  await fire(page.elements.get('block-add'), 'click')
  await settle()
  assert.deepEqual(postedAdd[0], { kind: 'nodeId', value: '66666666-6666-4666-8666-666666666666' })
  assert.equal(page.elements.get('block-value').value, '')
  const remove = findButtonByLabel(page.elements.get('blocks-list'), '解除屏蔽')
  await fire(remove, 'click')
  await settle()
  await fire(findButtonByLabel(page.elements.get('blocks-list'), '确认解除？'), 'click')
  await settle()
  const removed = page.calls.find(call => call.method === 'POST' && call.path === '/api/settings/blocks/remove')
  assert.deepEqual(JSON.parse(removed.body), { kind: 'ip', value: '10.0.0.9' })
})

test('操作审计：来源与动作渲染，params 只展示安全键，不泄露凭据样式字段', async () => {
  const page = await createPage({ authenticated: true, auditRecords: [
    { at: NOW, via: 'web', principal: 'node-operator', action: 'access.token.rotate', params: { taskId: TASK_ID, credentialRef: 'res:git', linkToken: 'TOP-SECRET-VALUE' } },
    { at: NOW, via: 'dsh-tab', principal: 'node-operator', action: 'peer.add', params: { nodeId: PEER_ID } },
  ] })
  const listText = textOf(page.elements.get('audit-list'))
  assert.equal(listText.includes('access.token.rotate'), true)
  assert.equal(listText.includes('网页'), true)
  assert.equal(listText.includes('DSH 标签页'), true)
  assert.equal(listText.includes('credentialRef=res:git'), true, '非敏感引用可以展示')
  assert.equal(listText.includes('TOP-SECRET-VALUE'), false, '白名单外字段一律不展示')
  assert.equal(listText.includes(TASK_ID), false, '长 id 以短号展示')
  assert.equal(listText.includes(TASK_ID.slice(0, 8)), true)
  assert.equal(listText.includes(PEER_ID.slice(0, 8)), true)
})

test('审计满一页时提供加载更多并按 offset 续取', async () => {
  const many = []
  for (let i = 0; i < 140; i++) many.push({ at: NOW, via: 'web', principal: 'node-operator', action: 'settings.audit.read' })
  const page = await createPage({ authenticated: true, auditRecords: many })
  assert.equal(page.elements.get('audit-more').hidden, false)
  await fire(page.elements.get('audit-more'), 'click')
  await settle()
  assert.ok(page.calls.some(call => call.path === '/api/settings/audit?limit=100&offset=100'))
  assert.equal(page.elements.get('audit-more').hidden, true, '剩余不足一页后收起')
})

test('会话失效：概览返回 401 时回到登录视图并提示重新登录', async () => {
  const page = await createPage({ authenticated: true, routes: [
    { method: 'GET', path: /^\/api\/settings\/overview$/, handler: () => ({ status: 401, data: { error: { code: 'AUTH_REQUIRED', message: '请先登录' } } }) },
  ] })
  assert.equal(page.elements.get('login-view').hidden, false)
  assert.equal(textOf(page.elements.get('login-error')).includes('登录已失效'), true)
})
