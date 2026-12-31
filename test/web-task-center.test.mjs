import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { NodeService } from '../lib/node-service.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'

const log = { info() {}, warn() {}, error() {} }

async function harness(t, { passphrase = 'test-passphrase-123' } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-web-task-center-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const nodeService = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: ['probe', 'file-echo'] },
  })
  await nodeService.init()
  let currentPassphrase = passphrase
  const web = new WebTaskServer({ nodeService, getPassphrase: async () => currentPassphrase || undefined, requirePassphrase: true, logger: log })
  const setPassphrase = async value => {
    currentPassphrase = value
    return web.sync()
  }
  await web.sync()
  t.after(() => web.stop())
  const base = `http://127.0.0.1:${web.boundPort}`
  await nodeService.setPublicBaseUrl(base)
  return { temp, nodeService, web, base, setPassphrase }
}

async function addTask(nodeService, overrides = {}) {
  const created = await nodeService.createTask({
    title: '探测任务',
    description: '接受探测指令',
    workflow: 'probe',
    probeReply: '好',
    ...overrides,
  }, { trigger: { kind: 'agent' } })
  return nodeService.waitForTask(created.taskId, { timeoutMs: 3000 })
}

async function post(base, path, body, cookie, contentType = 'application/json') {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': contentType, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
  let data = null
  try { data = await response.json() } catch {}
  return { response, data, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' }
}

async function login(base, passphrase = 'test-passphrase-123') {
  const result = await post(base, '/api/login', { passphrase })
  assert.equal(result.response.status, 200)
  assert.ok(result.cookie)
  return result.cookie
}

test('网页任务中心：旧任务类型、旧提交入口与旧反馈接口已删除，未登录不暴露任务', async t => {
  const h = await harness(t)
  const task = await addTask(h.nodeService)

  const page = await fetch(h.base + '/')
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /dsh-dev-worker-mesh/)
  assert.match(html, /任务中心/)
  assert.match(html, /搜索任务号、标题或描述/)
  assert.match(html, /id="task-target-node"/)
  assert.match(html, /id="task-description" name="description" rows="6" maxlength="20000"/, '补充说明 textarea 保留 20000 字上限')
  assert.match(html, /id="task-workflow-name"/)
  assert.match(html, /<form id="task-form" class="setting-form" novalidate>/, '提交表单为设置行结构')
  assert.equal(html.split('class="setting-row"').length - 1, 5, '五个设置行')
  assert.match(html, /class="setting-line"/)
  assert.match(html, /class="setting-title"/)
  assert.match(html, /class="setting-control"/)
  assert.match(html, /class="setting-hint">留空自行判断；填写仅该节点接取。/, '目标节点提示为必须语义')
  assert.match(html, /class="setting-hint">留空自动匹配；填写仅同名工作流。/, '工作流名称提示为必须语义')
  assert.match(html, /class="setting-hint">说明目标、背景与验收标准。/, '任务描述提示为必须语义')
  assert.equal(html.includes('<details'), false, '卡片级说明按钮已删除')
  assert.equal(html.split('<select').length - 1, 1, '仅已知任务流一个下拉框')
  assert.match(html, /<select id="task-known-workflow" name="knownWorkflow">/, '已知任务流选择控件')
  assert.match(html, /<option value="">不指定（自动判断）<\/option>/, '首个选项为不指定')
  assert.match(html, /id="task-workflow-info" class="workflow-info" hidden/, '节点信息容器默认隐藏')
  assert.match(html, /id="task-template" class="template-block" hidden/, '模板输入容器默认隐藏')
  assert.match(html, /for="task-known-workflow">已知任务流<\/label>/, '已知任务流标签')
  assert.match(html, /id="status-filter" class="status-tabs" role="group" aria-label="按状态筛选"/, '状态筛选保留容器 id 并改为 tabs')
  assert.equal((html.match(/class="status-tab"/g) || []).length, 6, '六个状态 tab')
  for (const status of ['all', 'active', 'needs_info', 'succeeded', 'failed', 'cancelled']) {
    assert.match(html, new RegExp('data-status="' + status + '"'), '状态 tab 覆盖 ' + status)
  }
  assert.match(html, /data-status="all" aria-pressed="true"/, '默认选中全部')
  assert.equal((html.match(/aria-pressed="false"/g) || []).length, 5, '其余 tab 未选中')
  const leads = [...html.matchAll(/<p class="lead">([^<]*)<\/p>/g)].map(match => match[1])
  assert.ok(leads.length >= 2, '登录与页头各保留一条 lead')
  for (const lead of leads) {
    assert.ok(lead.length <= 20, 'lead 为单行短句')
    assert.equal(lead.includes('轻量适配'), false, '登录后不重复路由长说明')
  }
  assert.equal(html.includes('发布任务'), false, '动作统一为提交任务')
  assert.equal(html.includes('任务标题'), false, '字段统一为任务名称')
  assert.match(html, /通信未加密，仅限可信网络/, '页脚保留安全核心含义')
  assert.equal(html.includes('隔离工作区'), false)
  assert.equal(html.includes('workflowId'), false)
  assert.equal(html.includes('name="workflow"'), false)
  assert.equal(html.includes('id="workflow"'), false)
  assert.equal(html.includes('提交修复问题'), false)
  assert.equal(html.includes('type="file"'), false)
  assert.equal(html.includes('data-type="validation"'), false)
  assert.equal(html.includes('自动验证'), false)
  assert.equal(html.includes('修复任务'), false)
  assert.equal(html.includes('演练'), false)
  assert.equal(html.includes('test-passphrase-123'), false)
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/)
  assert.equal(page.headers.get('x-frame-options'), 'DENY')

  const app = await fetch(h.base + '/app.js')
  assert.equal(app.status, 200)
  const appText = await app.text()
  assert.match(appText, /\/api\/tasks/)
  assert.match(appText, /origin === 'remote'/)
  assert.match(appText, /origin origin-remote/)
  assert.equal(appText.includes('workflowId'), false)
  assert.match(appText, /task-target-node/)
  assert.match(appText, /task-workflow-name/)
  assert.match(appText, /task-known-workflow/)
  assert.match(appText, /\/api\/workflow-catalog/)
  assert.match(appText, /renderTaskPromptTemplate/)
  assert.match(appText, /workflowMatched === true/)
  assert.match(appText, /workflowMatched === false/)
  assert.equal(appText.includes('/api/feedback'), false)
  assert.equal(appText.includes('FormData'), false)
  assert.equal(appText.includes('onboardingResult'), false)
  assert.equal(appText.includes('/api/jobs/'), false)
  assert.equal((await fetch(h.base + '/app.css')).status, 200)

  const status = await (await fetch(h.base + '/api/status')).json()
  assert.deepEqual(status, { authenticated: false })
  assert.equal((await fetch(h.base + '/api/tasks')).status, 401)
  assert.equal((await fetch(h.base + '/api/tasks/' + task.taskId)).status, 401)
  assert.equal((await fetch(h.base + '/api/tasks/' + task.taskId + '/files/0')).status, 401)
  const removed = await fetch(h.base + '/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'x', text: 'y' }) })
  assert.equal(removed.status, 404)
  assert.equal((await fetch(h.base + '/tasks/BF-20261223-001')).status, 404)

  const wrongType = await post(h.base, '/api/login', { passphrase: 'test-passphrase-123' }, '', 'text/plain')
  assert.equal(wrongType.response.status, 415)
  for (let i = 0; i < 5; i++) {
    const attempt = await post(h.base, '/api/login', { passphrase: `wrong-${i}` })
    assert.equal(attempt.response.status, 401)
  }
  const blocked = await post(h.base, '/api/login', { passphrase: 'test-passphrase-123' })
  assert.equal(blocked.response.status, 429)
})

test('登录后网页任务中心可查看节点任务与详情并下载文件', async t => {
  const h = await harness(t)
  const task = await addTask(h.nodeService, { title: '网页可见性', probeReply: '节点任务结果' })
  const bytes = Buffer.from('abcdef')
  const file = await h.nodeService.addFile(task.taskId, { name: '输出.txt', mediaType: 'text/plain', role: 'output', data: bytes })

  const cookie = await login(h.base)
  const headers = { cookie }
  const list = await (await fetch(h.base + '/api/tasks?status=succeeded', { headers })).json()
  assert.equal(list.ok, true)
  assert.equal(list.total, 1)
  assert.equal(list.tasks[0].id, task.taskId)
  assert.equal(list.tasks[0].type, 'node')
  assert.equal(list.tasks[0].typeLabel, '通用任务')

  const detail = (await (await fetch(h.base + '/api/tasks/' + task.taskId, { headers })).json()).task
  assert.equal(detail.result.summary, '节点任务结果')
  assert.equal(detail.files.length, 1)
  assert.equal(detail.files[0].fileId, file.fileId)
  const download = await fetch(h.base + detail.files[0].downloadPath, { headers })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
  const range = await fetch(h.base + detail.files[0].downloadPath, { headers: { ...headers, range: 'bytes=1-3' } })
  assert.equal(range.status, 206)
  assert.equal(await range.text(), 'bcd')

  const needsInfo = await (await fetch(h.base + '/api/tasks?status=needs_info', { headers })).json()
  assert.equal(needsInfo.ok, true)
  assert.equal(needsInfo.total, 0)
  assert.ok(Object.prototype.hasOwnProperty.call(needsInfo.counts.byStatus, 'needs_info'), '读模型计数包含需要补充')

  const legacy = await fetch(h.base + '/api/tasks/BF-20261223-002', { headers })
  assert.equal(legacy.status, 404)
  assert.equal((await legacy.json()).error.code, 'TASK_NOT_FOUND')
  assert.equal((await fetch(h.base + '/api/tasks/' + task.taskId + '/files/not-a-file', { headers })).status, 404)
  assert.equal(JSON.stringify(detail).includes(h.temp), false)
})

test('网页任务中心单页与节点任务路径深链使用同一页面', async t => {
  const h = await harness(t)
  const task = await addTask(h.nodeService)
  const root = await fetch(h.base + '/')
  const list = await fetch(h.base + '/tasks')
  const deep = await fetch(h.base + '/tasks/' + task.taskId)
  assert.equal(root.status, 200)
  const html = await root.text()
  assert.equal(await list.text(), html)
  assert.equal(await deep.text(), html)
  assert.match(html, /任务中心/)
  assert.equal(html.includes('data-type="validation"'), false)
  const script = await (await fetch(h.base + '/app.js')).text()
  assert.match(script, /\/api\/tasks\?/)
  assert.match(script, /tasksJson/)
  assert.match(script, /seq !== state\.listSeq/)
  assert.match(script, /data-task-id/)
  assert.equal(script.includes('/api/feedback'), false)
})

test('任务中心服务：sync 启停、缺失口令和端口占用不假称运行', async t => {
  const h = await harness(t, { passphrase: '' })
  let status = await h.web.status()
  assert.equal(status.running, false)
  assert.match(status.error, /访问口令/)

  status = await h.setPassphrase('test-passphrase-123')
  assert.equal(status.running, true)
  assert.equal(status.error, null)
  assert.match(status.urls[0], /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(status.passphraseConfigured, true)
  assert.equal(JSON.stringify(status).includes('test-passphrase-123'), false)

  await h.nodeService.saveConfigPatch({ enabled: false })
  status = await h.web.sync()
  assert.equal(status.running, false)
  assert.equal(status.enabled, false)

  const blocker = createServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => blocker.close(resolve)))
  const occupied = blocker.address().port
  await h.nodeService.saveConfigPatch({ enabled: true, port: occupied })
  status = await h.web.sync()
  assert.equal(status.running, false)
  assert.match(status.error, /已被占用|启动失败/)
})

test('网页提交任务：未登录拒绝，登录后仅凭任务名称与描述创建网页来源通用任务', async t => {
  const h = await harness(t)
  const denied = await post(h.base, '/api/node-tasks', { title: '越权任务', description: '不应创建' })
  assert.equal(denied.response.status, 401)
  assert.equal(denied.data.error.code, 'LOGIN_REQUIRED')
  assert.equal((await h.nodeService.listTasks()).length, 0)

  const cookie = await login(h.base)
  const missingTitle = await post(h.base, '/api/node-tasks', { title: '   ', description: '缺少标题' }, cookie)
  assert.equal(missingTitle.response.status, 400)
  assert.equal(missingTitle.data.error.code, 'TASK_TITLE_REQUIRED')
  const missingDescription = await post(h.base, '/api/node-tasks', { title: '缺少描述', description: '  ' }, cookie)
  assert.equal(missingDescription.response.status, 400)
  assert.equal(missingDescription.data.error.code, 'TASK_DESCRIPTION_REQUIRED')
  assert.equal((await h.nodeService.listTasks()).length, 0)

  h.nodeService.workRunner = async () => ({ summary: '网页任务已完成', artifacts: [] })
  const created = await post(h.base, '/api/node-tasks', { title: '  网页发布验收  ', description: '  验证网页提交后可按任务号查看。  ' }, cookie)
  assert.equal(created.response.status, 201)
  assert.equal(created.data.ok, true)
  const task = created.data.task
  assert.match(task.taskId, /^[0-9a-f-]{36}$/i)
  assert.equal(task.title, '网页发布验收')
  assert.equal(task.description, '验证网页提交后可按任务号查看。')
  assert.equal(task.trigger.kind, 'web')
  assert.equal(task.workflow, 'work')
  assert.equal(task.autoRoute, true)
  assert.equal(task.mode, 'local')
  const finished = await h.nodeService.waitForTask(task.taskId, { timeoutMs: 3000 })
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.result.summary, '网页任务已完成')

  const listed = await (await fetch(h.base + '/api/tasks?limit=200', { headers: { cookie } })).json()
  assert.equal(listed.ok, true)
  const item = listed.tasks.find(entry => entry.id === task.taskId)
  assert.ok(item)
  assert.equal(item.title, '网页发布验收')
  assert.equal(item.sourceLabel, '网页')
  assert.equal(item.typeLabel, '通用任务')
  const detail = await (await fetch(h.base + '/api/tasks/' + task.taskId, { headers: { cookie } })).json()
  assert.equal(detail.task.description, '验证网页提交后可按任务号查看。')
  assert.equal(detail.task.sourceLabel, '网页')
  assert.equal(detail.task.origin, 'local')
})

class FakeNode {
  constructor(tag, document) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = document
    this.childNodes = []
    this.parentNode = null
    this.attributes = new Map()
    this.listeners = new Map()
    this.className = ''
    this.textContent = ''
    this.hidden = false
    this.disabled = false
    this.value = ''
    const element = this
    this.classList = {
      contains(name) { return String(element.className).split(/\s+/).includes(name) },
      add(...names) {
        const classes = new Set(String(element.className).split(/\s+/).filter(Boolean))
        names.forEach(name => classes.add(name))
        element.className = [...classes].join(' ')
      },
      remove(...names) {
        const removed = new Set(names)
        element.className = String(element.className).split(/\s+/).filter(name => name && !removed.has(name)).join(' ')
      },
    }
  }
  get firstChild() { return this.childNodes[0] || null }
  get offsetParent() { return this.hidden ? null : this }
  appendChild(node) {
    if (node.fragment) {
      for (const child of [...node.childNodes]) this.appendChild(child)
      node.childNodes = []
      return node
    }
    this.childNodes.push(node)
    node.parentNode = this
    return node
  }
  removeChild(node) {
    const index = this.childNodes.indexOf(node)
    if (index >= 0) this.childNodes.splice(index, 1)
    node.parentNode = null
    return node
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
  }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this }
  scrollIntoView() {}
  querySelectorAll(selector) {
    const found = []
    const visit = node => {
      for (const child of node.childNodes) {
        if (selector === '[data-task-id]' && child.getAttribute('data-task-id') !== null) found.push(child)
        if (selector === '[data-status]' && child.getAttribute('data-status') !== null) found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
}

class FakeFragment extends FakeNode {
  constructor(document) {
    super('fragment', document)
    this.fragment = true
  }
}

const PAGE_IDS = [
  'login-view', 'app-view', 'login-form', 'passphrase', 'login-button', 'login-error',
  'connection-state', 'connection-text', 'global-message', 'refresh-button', 'search-input',
  'status-filter', 'result-count', 'workspace', 'list-pane', 'list-error', 'task-list', 'list-empty',
  'list-empty-text', 'detail-pane', 'detail-placeholder', 'detail-content', 'open-composer',
  'task-composer', 'task-form', 'task-title', 'task-description', 'task-target-node', 'task-workflow-name',
  'task-known-workflow', 'task-workflow-info', 'task-template',
  'composer-error', 'submit-task', 'cancel-task',
]
const INITIAL_HIDDEN_IDS = [
  'login-view', 'app-view', 'global-message', 'list-error', 'list-empty', 'detail-content',
  'task-composer', 'composer-error', 'task-workflow-info', 'task-template',
]

function pageElement(id, document) {
  const tag = ['login-form', 'task-form'].includes(id) ? 'form'
    : id === 'task-known-workflow' ? 'select'
    : ['passphrase', 'search-input', 'task-title', 'task-target-node', 'task-workflow-name'].includes(id) ? 'input'
    : id === 'task-description' ? 'textarea'
    : ['login-button', 'refresh-button', 'open-composer', 'submit-task', 'cancel-task'].includes(id) ? 'button'
    : id.endsWith('-view') || id === 'task-composer' ? 'section'
    : id.includes('error') || id === 'result-count' ? 'p'
    : id === 'connection-text' ? 'span' : 'div'
  const node = new FakeNode(tag, document)
  node.id = id
  node.setAttribute('id', id)
  node.hidden = INITIAL_HIDDEN_IDS.includes(id)
  if (id === 'open-composer') node.setAttribute('aria-expanded', 'false')
  return node
}

function jsonResponse(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data }
}

async function settle() {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 8; j++) await Promise.resolve()
    await new Promise(resolve => setImmediate(resolve))
  }
}

function fire(node, type, extra = {}) {
  const event = { preventDefault() {}, target: node, ...extra }
  const chain = []
  let current = node
  while (current) { chain.push(current); current = current.parentNode }
  const pending = []
  for (const current of chain) {
    for (const listener of current.listeners.get(type) || []) pending.push(listener(event))
  }
  return Promise.all(pending)
}

function findByClass(node, className) {
  if (String(node.className || '').split(/\s+/).includes(className)) return node
  for (const child of node.childNodes) {
    const match = findByClass(child, className)
    if (match) return match
  }
  return null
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

function collectByTag(node, tagName) {
  const out = []
  const visit = current => {
    for (const child of current.childNodes) {
      if (child.tagName === tagName) out.push(child)
      else visit(child)
    }
  }
  visit(node)
  return out
}

async function loadTaskCenter(fetchImpl) {
  const document = { activeElement: null, hidden: false, getElementById() { return null } }
  const elements = new Map(PAGE_IDS.map(id => [id, pageElement(id, document)]))
  document.getElementById = id => elements.get(id) || null
  document.createElement = tag => new FakeNode(tag, document)
  document.createDocumentFragment = () => new FakeFragment(document)
  const taskTitle = elements.get('task-title')
  const taskDescription = elements.get('task-description')
  const taskTargetNode = elements.get('task-target-node')
  const taskWorkflowName = elements.get('task-workflow-name')
  elements.get('task-form').reset = () => { taskTitle.value = ''; taskDescription.value = ''; taskTargetNode.value = ''; taskWorkflowName.value = '' }
  const knownWorkflow = elements.get('task-known-workflow')
  elements.get('task-form').reset = () => { taskTitle.value = ''; taskDescription.value = ''; taskTargetNode.value = ''; taskWorkflowName.value = ''; knownWorkflow.value = '' }
  const location = { pathname: '/', search: '' }
  const intervals = []
  const window = {
    location,
    history: {
      replaceState(_state, _title, url) {
        const parsed = new URL(url, 'http://localhost')
        location.pathname = parsed.pathname
        location.search = parsed.search
      },
    },
    matchMedia: () => ({ matches: false }),
    setTimeout, clearTimeout,
    setInterval(callback, delay) { intervals.push({ callback, delay }); return intervals.length },
    addEventListener() {},
  }
  const calls = []
  const fetch = async (path, options = {}) => {
    const call = { path: String(path), method: options.method || 'GET', options, body: typeof options.body === 'string' ? options.body : null }
    calls.push(call)
    return fetchImpl(call)
  }
  const script = await readFile(new URL('../lib/web/task-center.js', import.meta.url), 'utf8')
  runInNewContext(script, { window, document, Node: FakeNode, URLSearchParams, fetch }, { filename: 'task-center.js' })
  await settle()
  return { elements, document, window, calls, intervals, location }
}

test('网页任务中心脚本：展开发布表单，以任务名称和描述提交后清空、刷新并选中新任务', async () => {
  const taskId = '11111111-1111-4111-8111-111111111111'
  const now = '2026-12-24T08:00:00.000Z'
  let tasks = []
  let posted = null
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks, total: tasks.length, counts: { total: tasks.length, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      posted = JSON.parse(call.body)
      const task = { id: taskId, type: 'node', typeLabel: '通用任务', title: posted.title, status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', active: true, origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, selfChecked: false }
      tasks = [task]
      return jsonResponse(201, { ok: true, task: { taskId, title: posted.title, description: posted.description, status: 'running', trigger: { kind: 'web' } } })
    }
    if (pathname === '/api/tasks/' + taskId) return jsonResponse(200, { ok: true, task: { ...tasks[0], description: posted.description, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } } })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const composer = elements.get('task-composer')
  const openButton = elements.get('open-composer')
  const title = elements.get('task-title')
  const description = elements.get('task-description')
  const submitButton = elements.get('submit-task')
  const composerError = elements.get('composer-error')
  assert.equal(composer.hidden, true)
  assert.equal(openButton.getAttribute('aria-expanded'), 'false')

  await fire(openButton, 'click')
  assert.equal(composer.hidden, false)
  assert.equal(openButton.getAttribute('aria-expanded'), 'true')
  assert.equal(document.activeElement, title)
  title.value = '  网页发布新任务  '
  description.value = '  描述发布后的预期结果。  '
  await fire(elements.get('task-form'), 'submit')
  await settle()

  const postCall = page.calls.find(call => call.path === '/api/node-tasks')
  assert.equal(postCall.method, 'POST')
  assert.equal(postCall.options.credentials, 'same-origin')
  assert.equal(postCall.options.headers['Content-Type'], 'application/json')
  assert.deepEqual(posted, { title: '网页发布新任务', description: '描述发布后的预期结果。' })
  assert.equal(composer.hidden, true)
  assert.equal(openButton.getAttribute('aria-expanded'), 'false')
  assert.equal(title.value, '')
  assert.equal(description.value, '')
  assert.equal(composerError.hidden, true)
  assert.equal(submitButton.disabled, false)
  assert.equal(submitButton.textContent, '提交任务')
  assert.equal(elements.get('global-message').hidden, false)
  assert.match(elements.get('global-message').textContent, /任务已提交/)
  assert.equal(page.location.pathname, '/tasks/' + taskId)
  assert.match(findByClass(elements.get('task-list'), 'task-card').className, /selected/)
  assert.equal(findByClass(elements.get('detail-content'), 'detail-title').textContent, '网页发布新任务')
  assert.match(textOf(findByClass(elements.get('detail-content'), 'key-values')), /自检未完成自检/)
  assert.ok(page.calls.filter(call => call.path.startsWith('/api/tasks?')).length >= 2)
  assert.ok(page.calls.some(call => call.path === '/api/tasks/' + taskId))
})

test('网页任务中心脚本：空白校验、提交失败保留输入，登录失效回到登录', async () => {
  const now = '2026-12-24T08:00:00.000Z'
  const existing = { id: '22222222-2222-4222-8222-222222222222', type: 'node', typeLabel: '通用任务', title: '已有任务', status: 'succeeded', statusLabel: '已完成', statusGroup: 'succeeded', statusTone: 'ok', origin: 'local', sourceLabel: '网页', summary: '完成', createdAt: now, updatedAt: now, fileCount: 0 }
  let publishMode = 'none'
  let publishAttempts = 0
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [existing], total: 1, counts: { total: 1, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      publishAttempts++
      if (publishMode === 'network') return Promise.reject(new TypeError('fetch failed'))
      if (publishMode === 'server') return jsonResponse(503, { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: '执行节点暂不可用' } })
      if (publishMode === 'auth') return jsonResponse(401, { ok: false, error: { code: 'LOGIN_REQUIRED', message: '请先输入访问口令' } })
      return jsonResponse(500, { ok: false, error: { code: 'UNEXPECTED', message: '未预期的发布请求' } })
    }
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const composer = elements.get('task-composer')
  const title = elements.get('task-title')
  const description = elements.get('task-description')
  const submitButton = elements.get('submit-task')
  const composerError = elements.get('composer-error')
  const form = elements.get('task-form')
  await fire(elements.get('open-composer'), 'click')
  title.value = '   '
  description.value = '保留描述'
  await fire(form, 'submit')
  assert.equal(publishAttempts, 0)
  assert.equal(composerError.hidden, false)
  assert.equal(composerError.textContent, '请输入任务名称')
  assert.equal(document.activeElement, title)
  title.value = '保留标题'
  description.value = '   '
  await fire(form, 'submit')
  assert.equal(publishAttempts, 0)
  assert.equal(composerError.textContent, '请输入任务描述')
  assert.equal(document.activeElement, description)

  description.value = '保留描述'
  publishMode = 'network'
  await fire(form, 'submit')
  assert.equal(publishAttempts, 1)
  assert.equal(composer.hidden, false)
  assert.equal(composerError.hidden, false)
  assert.match(composerError.textContent, /^提交失败：无法连接服务/)
  assert.equal(title.value, '保留标题')
  assert.equal(description.value, '保留描述')
  assert.equal(title.disabled, false)
  assert.equal(description.disabled, false)
  assert.equal(submitButton.disabled, false)
  assert.equal(submitButton.textContent, '提交任务')
  assert.equal(elements.get('connection-state').className, 'connection offline')
  assert.equal(elements.get('connection-text').textContent, '连接中断')

  publishMode = 'server'
  await fire(form, 'submit')
  assert.equal(publishAttempts, 2)
  assert.equal(composerError.textContent, '提交失败：执行节点暂不可用')
  assert.equal(title.value, '保留标题')
  assert.equal(description.value, '保留描述')
  assert.equal(submitButton.disabled, false)
  assert.equal(elements.get('connection-text').textContent, '服务异常')

  publishMode = 'auth'
  await fire(form, 'submit')
  assert.equal(publishAttempts, 3)
  assert.equal(elements.get('login-view').hidden, false)
  assert.equal(elements.get('app-view').hidden, true)
  assert.equal(elements.get('login-error').textContent, '登录已过期，请重新输入访问口令')
  assert.equal(composer.hidden, false)
  assert.equal(composerError.hidden, true)
  assert.equal(title.value, '保留标题')
  assert.equal(description.value, '保留描述')
  assert.equal(title.disabled, false)
  assert.equal(description.disabled, false)
  assert.equal(submitButton.disabled, false)
  assert.equal(elements.get('open-composer').disabled, false)
  assert.equal(submitButton.textContent, '提交任务')
})

test('网页任务中心脚本：三秒轮询刷新列表时保留正在填写的发布内容', async () => {
  const now = '2026-12-24T08:00:00.000Z'
  let existing = { id: '33333333-3333-4333-8333-333333333333', type: 'node', typeLabel: '通用任务', title: '轮询前', status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0 }
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [existing], total: 1, counts: { total: 1, byStatus: {} }, offset: 0, limit: 200 })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  const composer = elements.get('task-composer')
  const title = elements.get('task-title')
  const description = elements.get('task-description')
  await fire(elements.get('open-composer'), 'click')
  title.value = '正在填写的标题'
  description.value = '正在填写的描述，不能被轮询清空。'
  existing = { ...existing, title: '后台已更新', updatedAt: '2026-12-24T08:00:03.000Z' }
  assert.equal(page.intervals.length, 1)
  assert.equal(page.intervals[0].delay, 3000)
  elements.get('list-pane').scrollTop = 140
  page.intervals[0].callback()
  await settle()
  assert.equal(composer.hidden, false)
  assert.equal(title.value, '正在填写的标题')
  assert.equal(description.value, '正在填写的描述，不能被轮询清空。')
  assert.equal(findByClass(elements.get('task-list'), 'task-title').textContent, '后台已更新')
  assert.equal(elements.get('list-pane').scrollTop, 140, '列表滚动位置不应被轮询重渲染重置')
  const card = findByClass(elements.get('task-list'), 'task-card')
  const cardText = textOf(card)
  assert.equal(cardText.includes('33333333-3333-4333-8333-333333333333'), false, '卡片不应展示完整 UUID')
  assert.ok(cardText.includes('#33333333'), '卡片应展示短任务号')
  assert.match(cardText, /执行中/)
  assert.ok(findByClass(card, 'task-card-time'), '卡片应保留紧凑更新时间')
})

test('网页任务中心布局：桌面双列独立滚动占满视口，窄屏回退整页滚动，任务卡片紧凑', async () => {
  const css = await readFile(new URL('../lib/web/task-center.css', import.meta.url), 'utf8')
  const script = await readFile(new URL('../lib/web/task-center.js', import.meta.url), 'utf8')
  const rule = selector => {
    const match = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}').exec(css)
    return match ? match[1] : null
  }
  const shell = rule('.shell')
  assert.ok(shell, 'shell 规则必须存在')
  assert.match(shell, /height:100vh/)
  assert.match(shell, /display:flex/)
  assert.match(shell, /flex-direction:column/)
  const appView = rule('#app-view')
  assert.ok(appView, '#app-view 必须成为弹性容器')
  assert.match(appView, /flex:1/)
  assert.match(appView, /min-height:0/)
  assert.match(appView, /overflow-y:auto/, '表单展开导致内容超高时由应用区滚动，页脚不遮挡内容')
  const workspace = rule('.workspace')
  assert.ok(workspace, 'workspace 规则必须存在')
  assert.match(workspace, /align-items:stretch/)
  assert.match(workspace, /flex:1/)
  assert.match(workspace, /min-height:280px/)
  for (const pane of ['.list-pane', '.detail-pane']) {
    const body = rule(pane)
    assert.ok(body, pane + ' 规则必须存在')
    assert.match(body, /min-height:0/)
    assert.match(body, /overflow-y:auto/)
    assert.match(body, /overscroll-behavior:contain/)
  }
  assert.equal(css.includes('position:sticky'), false, '桌面双列由独立滚动容器接管，不再依赖 sticky')
  assert.match(css, /@media \(max-width:900px\)\{[\s\S]*?\.list-pane,\.detail-pane\{overflow:visible;overscroll-behavior:auto;padding:0\}/, '窄屏回退整页滚动')
  const card = rule('.task-card')
  assert.ok(card, 'task-card 规则必须存在')
  assert.match(card, /padding:9px 12px 10px/)
  assert.match(card, /border-radius:12px/)
  const listRule = rule('.task-list')
  assert.ok(listRule, 'task-list 规则必须存在')
  assert.match(listRule, /grid-template-columns:minmax\(0,1fr\)/, '列表列不得被nowrap内容撑出横向滚动')
  const title = rule('.task-title')
  assert.ok(title, 'task-title 规则必须存在')
  assert.match(title, /white-space:nowrap/)
  assert.match(title, /text-overflow:ellipsis/)
  assert.ok(rule('.task-id-short'), '卡片应使用短任务号样式')
  assert.ok(rule('.task-meta'), '卡片元信息行样式必须存在')
  assert.equal(css.includes('.task-id{'), false, '完整 UUID 长文本样式应移除')
  assert.equal(css.includes('.task-footer'), false, '旧卡片页脚样式应移除')
  assert.match(script, /task-id-short/)
  assert.match(script, /task-card-time/)
  assert.match(script, /listPane\.scrollTop = listScrollTop/)
  assert.match(script, /detailPane\.scrollTop = detailScrollTop/)
})

test('网页任务中心脚本：选中详情后轮询更新分别保留列表与详情的滚动位置', async () => {
  const now = '2026-12-24T08:00:00.000Z'
  const base = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', type: 'node', typeLabel: '通用任务', title: '滚动保持', status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0 }
  let existing = { ...base }
  let detail = { ...base, mode: 'local', executionLabel: '本机执行', files: [], description: '用于撑高详情的描述。'.repeat(60), result: { summary: '摘要' } }
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [existing], total: 1, counts: { total: 1, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/tasks/' + detail.id) return jsonResponse(200, { ok: true, task: detail })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  const card = elements.get('task-list').querySelectorAll('[data-task-id]')[0]
  await fire(card, 'click')
  await settle()
  assert.equal(findByClass(elements.get('detail-content'), 'detail-title').textContent, '滚动保持')
  elements.get('list-pane').scrollTop = 120
  elements.get('detail-pane').scrollTop = 240
  existing = { ...existing, title: '滚动保持更新', updatedAt: '2026-12-24T08:00:04.000Z' }
  detail = { ...detail, title: '滚动保持更新', updatedAt: '2026-12-24T08:00:04.000Z' }
  page.intervals[0].callback()
  await settle()
  assert.equal(findByClass(elements.get('task-list'), 'task-title').textContent, '滚动保持更新')
  assert.equal(findByClass(elements.get('detail-content'), 'detail-title').textContent, '滚动保持更新')
  assert.equal(elements.get('list-pane').scrollTop, 120, '轮询重渲染不应重置列表滚动位置')
  assert.equal(elements.get('detail-pane').scrollTop, 240, '轮询重渲染不应重置详情滚动位置')
})
test('网页任务中心脚本：详情展示任务自检状态，旧任务缺失该字段时不渲染 undefined', async () => {
  const now = '2026-12-24T08:00:00.000Z'
  const checked = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', type: 'node', typeLabel: '通用任务', title: '已自检任务', status: 'succeeded', statusLabel: '已完成', statusGroup: 'succeeded', statusTone: 'ok', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, selfChecked: true, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } }
  const legacy = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', type: 'node', typeLabel: '通用任务', title: '旧任务', status: 'succeeded', statusLabel: '已完成', statusGroup: 'succeeded', statusTone: 'ok', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0 }
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [checked, legacy], total: 2, counts: { total: 2, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/tasks/' + checked.id) return jsonResponse(200, { ok: true, task: checked })
    if (pathname === '/api/tasks/' + legacy.id) return jsonResponse(200, { ok: true, task: legacy })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  const cardFor = id => elements.get('task-list').querySelectorAll('[data-task-id]').find(node => node.getAttribute('data-task-id') === id)
  await fire(cardFor(checked.id), 'click')
  await settle()
  assert.equal(findByClass(elements.get('detail-content'), 'detail-title').textContent, '已自检任务')
  assert.match(textOf(findByClass(elements.get('detail-content'), 'key-values')), /自检已完成自检/)
  await fire(cardFor(legacy.id), 'click')
  await settle()
  assert.equal(findByClass(elements.get('detail-content'), 'detail-title').textContent, '旧任务')
  const legacyInfo = textOf(findByClass(elements.get('detail-content'), 'key-values'))
  assert.equal(legacyInfo.includes('undefined'), false)
  assert.equal(legacyInfo.includes('自检'), false)
  assert.equal(textOf(elements.get('detail-content')).includes('undefined'), false)
})

test('网页任务中心脚本：任务卡片与详情按 true/false/null 渲染工作流匹配标志', async () => {
  const now = '2026-12-25T08:00:00.000Z'
  const base = { type: 'node', typeLabel: '通用任务', status: 'succeeded', statusLabel: '已完成', statusGroup: 'succeeded', statusTone: 'ok', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } }
  const matched = { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '匹配任务', workflowMatched: true, matchedWorkflowName: '发布流程' }
  const unmatched = { ...base, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: '未匹配任务', workflowMatched: false }
  const legacy = { ...base, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', title: '未评估任务' }
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [matched, unmatched, legacy], total: 3, counts: { total: 3, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/tasks/' + matched.id) return jsonResponse(200, { ok: true, task: matched })
    if (pathname === '/api/tasks/' + unmatched.id) return jsonResponse(200, { ok: true, task: unmatched })
    if (pathname === '/api/tasks/' + legacy.id) return jsonResponse(200, { ok: true, task: legacy })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  const cardFor = id => elements.get('task-list').querySelectorAll('[data-task-id]').find(node => node.getAttribute('data-task-id') === id)

  const matchedBadge = findByClass(cardFor(matched.id), 'workflow-matched')
  assert.ok(matchedBadge)
  assert.equal(matchedBadge.textContent, '工作流匹配')
  assert.equal(matchedBadge.getAttribute('title'), '匹配工作流：发布流程')
  const unmatchedBadge = findByClass(cardFor(unmatched.id), 'workflow-unmatched')
  assert.ok(unmatchedBadge)
  assert.equal(unmatchedBadge.textContent, '未匹配工作流')
  assert.equal(findByClass(cardFor(legacy.id), 'workflow-matched'), null)
  assert.equal(findByClass(cardFor(legacy.id), 'workflow-unmatched'), null)

  await fire(cardFor(matched.id), 'click')
  await settle()
  assert.ok(findByClass(elements.get('detail-content'), 'workflow-matched'))
  assert.match(textOf(findByClass(elements.get('detail-content'), 'key-values')), /工作流匹配已匹配工作流：发布流程/)

  await fire(cardFor(unmatched.id), 'click')
  await settle()
  assert.ok(findByClass(elements.get('detail-content'), 'workflow-unmatched'))
  assert.match(textOf(findByClass(elements.get('detail-content'), 'key-values')), /工作流匹配未匹配工作流/)

  await fire(cardFor(legacy.id), 'click')
  await settle()
  const legacyDetail = elements.get('detail-content')
  assert.equal(findByClass(legacyDetail, 'workflow-matched'), null)
  assert.equal(findByClass(legacyDetail, 'workflow-unmatched'), null)
  assert.equal(textOf(findByClass(legacyDetail, 'key-values')).includes('工作流匹配'), false)
  assert.equal(textOf(legacyDetail).includes('undefined'), false)
})

test('网页任务中心脚本：可选目标节点与工作流名称留空不提交、填写时随发布提交并去除空白，详情展示读模型新字段', async () => {
  const now = '2026-12-26T08:00:00.000Z'
  const taskId = '55555555-5555-4555-8555-555555555555'
  const nodeId = '66666666-6666-4666-8666-666666666666'
  let posted = null
  const detail = { id: taskId, type: 'node', typeLabel: '通用任务', title: '指定任务', status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, selfChecked: false, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' }, targetNodeId: nodeId, requestedWorkflowName: '发布流程', selectedWorkflow: { nodeId, workflowId: 'wf-1', workflowName: '发布流程', revision: 2, selectedBy: 'source' } }
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [detail], total: 1, counts: { total: 1, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      posted = JSON.parse(call.body)
      return jsonResponse(201, { ok: true, task: { taskId, title: posted.title, description: posted.description, status: 'running', trigger: { kind: 'web' } } })
    }
    if (pathname === '/api/tasks/' + taskId) return jsonResponse(200, { ok: true, task: detail })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  await fire(elements.get('open-composer'), 'click')
  elements.get('task-title').value = '指定任务'
  elements.get('task-description').value = '验证可选高级字段。'
  await fire(elements.get('task-form'), 'submit')
  await settle()
  assert.deepEqual(posted, { title: '指定任务', description: '验证可选高级字段。' }, '可选字段留空时不进入发布载荷，基本提交不受影响')

  await fire(elements.get('open-composer'), 'click')
  elements.get('task-title').value = '指定任务'
  elements.get('task-description').value = '验证可选高级字段。'
  elements.get('task-target-node').value = '  ' + nodeId + '  '
  elements.get('task-workflow-name').value = ' 发布流程 '
  await fire(elements.get('task-form'), 'submit')
  await settle()
  assert.deepEqual(posted, { title: '指定任务', description: '验证可选高级字段。', targetNodeId: nodeId, workflowName: '发布流程' }, '填写时提交并去除首尾空白')

  const info = textOf(findByClass(elements.get('detail-content'), 'key-values'))
  assert.match(info, /目标节点/)
  assert.ok(info.includes(nodeId), '详情展示目标节点')
  assert.match(info, /要求的工作流发布流程/, '详情要求的工作流名称')
  assert.match(info, /绑定的工作流发布流程 · 修订 2 · 执行节点 /, '详情绑定工作流含名称、修订与执行节点')
})

test('网页任务中心脚本：状态 tabs 点击切换筛选、同步 aria-pressed 并随列表请求提交', async () => {
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [], total: 0, counts: { total: 0, byStatus: {} }, offset: 0, limit: 200 })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const filter = elements.get('status-filter')
  const makeTab = (status, pressed) => {
    const tab = new FakeNode('button', document)
    tab.setAttribute('data-status', status)
    tab.setAttribute('aria-pressed', pressed ? 'true' : 'false')
    filter.appendChild(tab)
    return tab
  }
  const allTab = makeTab('all', true)
  const needsInfoTab = makeTab('needs_info', false)
  await fire(needsInfoTab, 'click')
  await settle()
  assert.ok(page.calls.some(call => call.method === 'GET' && call.path.includes('status=needs_info')), '需要补充筛选进入列表请求')
  assert.equal(needsInfoTab.getAttribute('aria-pressed'), 'true', '点击后 aria-pressed 同步为选中')
  assert.equal(allTab.getAttribute('aria-pressed'), 'false', '原选中 tab 取消 aria-pressed')
  await fire(allTab, 'click')
  await settle()
  assert.equal(allTab.getAttribute('aria-pressed'), 'true', '切回全部恢复选中')
  assert.equal(needsInfoTab.getAttribute('aria-pressed'), 'false')
  const listCalls = page.calls.filter(call => call.method === 'GET' && call.path.startsWith('/api/tasks?'))
  assert.equal(listCalls[listCalls.length - 1].path.includes('status='), false, '全部状态不携带 status 查询参数')
})

test('网页任务中心布局：设置行左标题右控件、底部单行 hint、状态 tabs 且窄屏单列', async () => {
  const html = await readFile(new URL('../lib/web/task-center.html', import.meta.url), 'utf8')
  const css = await readFile(new URL('../lib/web/task-center.css', import.meta.url), 'utf8')
  const rule = selector => {
    const match = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}').exec(css)
    return match ? match[1] : null
  }
  assert.match(html, /id="composer-title">提交新任务</)
  assert.match(html, /<form id="task-form" class="setting-form" novalidate>/)
  assert.ok(rule('.setting-row'), 'setting-row 规则必须存在')
  const line = rule('.setting-line')
  assert.ok(line, 'setting-line 规则必须存在')
  assert.match(line, /display:flex/, '宽度够时左标题右控件')
  assert.match(rule('.setting-title'), /flex:0 0 112px/, '标题列定宽')
  assert.ok(rule('.setting-control'), 'setting-control 规则必须存在')
  const hint = rule('.setting-hint')
  assert.ok(hint, 'setting-hint 规则必须存在')
  assert.match(hint, /white-space:nowrap/, 'hint 视觉单行')
  assert.match(hint, /text-overflow:ellipsis/, '溢出省略')
  assert.match(rule('.form-actions'), /justify-content:flex-end/, '按钮在表单底部右侧')
  assert.equal(css.includes('.help-details'), false, '说明按钮样式已清理')
  assert.ok(rule('select'), '任务流下拉框具备基础样式')
  assert.ok(rule('.workflow-info'), '节点信息样式必须存在')
  assert.ok(rule('.template-block'), '模板输入区样式必须存在')
  assert.ok(rule('.template-field'), '模板输入字段样式必须存在')
  assert.match(css, /@media \(max-width:900px\)\{[\s\S]*?\.setting-line\{flex-direction:column/, '窄屏设置行变单列')
  assert.match(css, /@media \(max-width:900px\)\{[\s\S]*?\.setting-title\{flex:none;margin:0\}[\s\S]*?\.setting-control\{flex:none;width:100%\}/, '窄屏标题与控件不被 flex-basis 挤压或撑高')
  assert.ok(rule('.status-tabs'), '状态 tabs 容器样式必须存在')
  assert.ok(rule('.status-tab'), '状态 tab 样式必须存在')
  assert.match(rule('.status-tab[aria-pressed="true"]'), /background/, '选中 tab 有可见态')
  assert.equal((html.match(/<button type="button" class="status-tab"/g) || []).length, 6, '六个状态 tab 按钮')
  const labels = [...html.matchAll(/<label[^>]*>([^<]*)<\/label>/g)].map(match => match[1].trim()).filter(Boolean)
  for (const label of labels) assert.ok([...label].length <= 10, `设置标签不超过 10 字：${label}`)
  assert.equal(labels.some(label => label.includes('（可选）')), false, '可选性由占位与 hint 说明，标签保持短词')
  const fieldHints = [...html.matchAll(/<p class="setting-hint">([^<]*)<\/p>/g)].map(match => match[1].trim())
  assert.equal(fieldHints.length, 5, '每个设置行一条 hint')
  for (const hint of fieldHints) assert.ok([...hint].length <= 18, `设置描述保持单行短句：${hint}`)
  assert.equal(html.includes('onclick'), false)
  assert.equal(html.includes(' style="'), false, '不新增内联样式')
})

test('任务中心页头不再提供 Bot 页入口链接', async () => {
  const html = await readFile(new URL('../lib/web/task-center.html', import.meta.url), 'utf8')
  assert.equal(html.includes('href="/bot"'), false, '网页 Bot 页已删除，页头不再链接')
})

test('网页路由：/bot 与 /api/bot 已删除，任务中心、设置页与节点协议保持', async t => {
  const h = await harness(t)
  for (const path of ['/bot', '/bot.js', '/bot.css']) {
    const response = await fetch(h.base + path)
    assert.equal(response.status, 404, path + ' 不再提供网页 Bot')
    assert.equal((await response.json()).error, '未找到页面')
  }
  const apiBot = await fetch(h.base + '/api/bot/threads')
  assert.equal(apiBot.status, 404, '操作员 Bot API 已删除')
  assert.equal((await apiBot.json()).error, '未找到页面')
  assert.equal((await fetch(h.base + '/tasks')).status, 200, '任务中心页保持')
  assert.equal((await fetch(h.base + '/settings')).status, 200, '设置页保持')
  const node = await fetch(h.base + '/api/node/v1/identity')
  assert.equal(node.status, 401, '节点协议仍由节点鉴权接管')
  assert.equal((await node.json()).error.code, 'NODE_AUTH_INVALID')
  const cookie = await login(h.base)
  const status = await (await fetch(h.base + '/api/status', { headers: { cookie } })).json()
  assert.deepEqual(status, { authenticated: true }, '登录状态不再携带 Bot 字段')
})

test('任务中心页头提供设置页入口链接', async () => {
  const html = await readFile(new URL('../lib/web/task-center.html', import.meta.url), 'utf8')
  assert.match(html, /<a class="icon-btn" href="\/settings">设置<\/a>/)
  assert.equal(html.split('href="/settings"').length - 1, 1, '仅一个设置入口')
})

const LOCAL_NODE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const catalogFixture = () => ({
  ok: true,
  localNodeId: LOCAL_NODE_ID,
  workflows: [
    { nodeId: LOCAL_NODE_ID, nodeName: '本机工作站', nodeDescription: '开发机', local: true, online: true, workflowName: '发布流程', description: '按流程发布', revision: 3, selfChecked: true, taskPromptTemplate: { prompt: '按流程完成发布。', inputs: [{ label: '仓库', hint: '仓库地址', defaultValue: '', required: true }, { label: 'branch', hint: '', defaultValue: 'main', required: false }, { label: '环境', hint: '目标环境', defaultValue: 'staging', required: false }] }, lastConnectedAt: null, discoveryFetchedAt: null },
    { nodeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', nodeName: '构建节点', nodeDescription: '', local: false, online: true, workflowName: '构建流程', description: '', revision: 1, selfChecked: false, taskPromptTemplate: null, lastConnectedAt: '2026-12-30T08:00:00.000Z', discoveryFetchedAt: '2026-12-30T08:00:00.000Z' },
    { nodeId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', nodeName: '离线节点', nodeDescription: '', local: false, online: false, workflowName: '打包流程', description: '', revision: 2, selfChecked: false, taskPromptTemplate: null, lastConnectedAt: '2026-12-29T08:00:00.000Z', discoveryFetchedAt: '2026-12-29T08:00:00.000Z' },
  ],
})

const TEMPLATE_DESCRIPTION = ['任务输入：', '- 仓库：https://example.test/repo.git', '- branch：main', '- 环境：staging'].join('\n') + '\n\n任务提示词：\n按流程完成发布。'

test('网页任务中心脚本：已知任务流仅加载一次，选中自动回填并按统一规则组装模板描述', async () => {
  const taskId = '77777777-7777-4777-8777-777777777777'
  const now = '2026-12-30T08:00:00.000Z'
  let tasks = []
  let posted = null
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/workflow-catalog' && call.method === 'GET') return jsonResponse(200, catalogFixture())
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks, total: tasks.length, counts: { total: tasks.length, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      posted = JSON.parse(call.body)
      tasks = [{ id: taskId, type: 'node', typeLabel: '通用任务', title: posted.title, status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, selfChecked: false }]
      return jsonResponse(201, { ok: true, task: { taskId, title: posted.title, description: posted.description, status: 'running', trigger: { kind: 'web' } } })
    }
    if (pathname === '/api/tasks/' + taskId) return jsonResponse(200, { ok: true, task: { ...tasks[0], description: posted.description, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } } })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const catalogCalls = () => page.calls.filter(call => call.path === '/api/workflow-catalog')
  assert.equal(catalogCalls().length, 1, '登录后加载一次任务流目录')
  await fire(elements.get('open-composer'), 'click')
  page.intervals[0].callback()
  await settle()
  assert.equal(catalogCalls().length, 1, '展开面板与三秒轮询都不重复拉取目录')
  const select = elements.get('task-known-workflow')
  const options = collectByTag(select, 'OPTION')
  assert.deepEqual(options.map(option => option.value), ['', '0', '1', '2'])
  assert.equal(options[1].textContent, '发布流程 · 本机工作站 · 本机')
  assert.equal(options[2].textContent, '构建流程 · 构建节点 · 在线')
  assert.equal(options[3].textContent, '打包流程 · 离线节点 · 离线')
  const target = elements.get('task-target-node')
  const workflowName = elements.get('task-workflow-name')
  const template = elements.get('task-template')
  const info = elements.get('task-workflow-info')
  select.value = '0'
  await fire(select, 'change')
  assert.equal(target.value, LOCAL_NODE_ID, '选中自动回填目标节点')
  assert.equal(workflowName.value, '发布流程', '选中自动回填工作流名称')
  assert.equal(info.hidden, false)
  for (const fragment of ['本机工作站', LOCAL_NODE_ID, '修订 3', '已完成自检', '本机']) assert.ok(textOf(info).includes(fragment), '节点信息含 ' + fragment)
  assert.equal(template.hidden, false)
  assert.equal(findByClass(template, 'template-prompt').textContent, '按流程完成发布。')
  const fields = collectByTag(template, 'INPUT')
  assert.equal(fields.length, 3)
  assert.equal(fields[0].placeholder, '仓库地址')
  assert.equal(fields[1].placeholder, '默认：main')
  assert.equal(fields[2].placeholder, '目标环境')
  assert.equal(fields[0].value, '', '模板字段不预填值，提交时再回退默认值')
  assert.ok(textOf(template).includes('默认：staging'), 'hint 与默认值并存时另行提示默认值')
  assert.ok(textOf(findByClass(template, 'template-field')).includes('*'), '必填且无默认值的项标注必填')
  const title = elements.get('task-title')
  const description = elements.get('task-description')
  const composerError = elements.get('composer-error')
  title.value = '模板提交'
  await fire(elements.get('task-form'), 'submit')
  assert.equal(posted, null, '必填缺失时不提交')
  assert.equal(composerError.textContent, '请填写必填输入「仓库」')
  assert.equal(document.activeElement, fields[0], '缺失项聚焦')
  fields[0].value = '  https://example.test/repo.git  '
  await fire(fields[0], 'input')
  await fire(elements.get('task-form'), 'submit')
  await settle()
  assert.deepEqual(posted, { title: '模板提交', description: TEMPLATE_DESCRIPTION, targetNodeId: LOCAL_NODE_ID, workflowName: '发布流程' }, '按统一规则组装描述')
  assert.equal(select.value, '', '提交成功后清空选择')
  assert.equal(template.hidden, true, '提交成功后隐藏模板输入')
  assert.equal(info.hidden, true)
  assert.equal(textOf(template), '', '提交成功后清空模板输入')
  assert.equal(target.value, '')
  assert.equal(workflowName.value, '')
  await fire(elements.get('open-composer'), 'click')
  select.value = '0'
  await fire(select, 'change')
  const refilled = collectByTag(template, 'INPUT')
  assert.equal(refilled[0].value, '', '重新选中后模板输入值重置')
  refilled[0].value = 'https://example.test/repo.git'
  await fire(refilled[0], 'input')
  title.value = '模板补充提交'
  description.value = '补充一句要求。'
  await fire(elements.get('task-form'), 'submit')
  await settle()
  assert.equal(posted.description, TEMPLATE_DESCRIPTION + '\n\n补充说明：\n补充一句要求。', '有模板时描述作为补充说明拼接')
})

test('网页任务中心脚本：手动修改目标节点或工作流名称解除模板选择，精确匹配后重新选中', async () => {
  const taskId = '88888888-8888-4888-8888-888888888888'
  const remoteNodeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const now = '2026-12-30T08:00:00.000Z'
  let posted = null
  let attempts = 0
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/workflow-catalog' && call.method === 'GET') return jsonResponse(200, catalogFixture())
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [], total: 0, counts: { total: 0, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      attempts++
      posted = JSON.parse(call.body)
      return jsonResponse(201, { ok: true, task: { taskId, title: posted.title, description: posted.description, status: 'running', trigger: { kind: 'web' } } })
    }
    if (pathname === '/api/tasks/' + taskId) return jsonResponse(200, { ok: true, task: { id: taskId, type: 'node', typeLabel: '通用任务', title: posted.title, status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } } })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const select = elements.get('task-known-workflow')
  const target = elements.get('task-target-node')
  const workflowName = elements.get('task-workflow-name')
  const template = elements.get('task-template')
  const info = elements.get('task-workflow-info')
  await fire(elements.get('open-composer'), 'click')
  select.value = '0'
  await fire(select, 'change')
  assert.equal(template.hidden, false)
  workflowName.value = '另一个流程'
  await fire(workflowName, 'input')
  assert.equal(select.value, '', '精确匹配失败时清空选择')
  assert.equal(template.hidden, true, '解除选择后隐藏模板输入')
  assert.equal(info.hidden, true, '解除选择后隐藏节点信息')
  assert.equal(target.value, LOCAL_NODE_ID, '手填内容不被清空')
  elements.get('task-title').value = '手填提交'
  elements.get('task-description').value = '手填描述'
  await fire(elements.get('task-form'), 'submit')
  await settle()
  assert.equal(attempts, 1)
  assert.deepEqual(posted, { title: '手填提交', description: '手填描述', targetNodeId: LOCAL_NODE_ID, workflowName: '另一个流程' }, '解除选择后描述按手填原样提交')
  await fire(elements.get('open-composer'), 'click')
  target.value = LOCAL_NODE_ID
  await fire(target, 'input')
  assert.equal(select.value, '', '仅节点匹配不构成选中')
  workflowName.value = '发布流程'
  await fire(workflowName, 'input')
  assert.equal(select.value, '0', '重新精确匹配后自动选中')
  assert.equal(template.hidden, false)
  assert.equal(info.hidden, false)
  select.value = '1'
  await fire(select, 'change')
  assert.equal(target.value, remoteNodeId)
  assert.equal(workflowName.value, '构建流程')
  assert.equal(template.hidden, true, '无模板工作流不显示模板输入')
  elements.get('task-title').value = '无模板提交'
  await fire(elements.get('task-form'), 'submit')
  assert.equal(attempts, 1, '无模板时描述仍必填')
  assert.equal(elements.get('composer-error').textContent, '请输入任务描述')
  assert.equal(document.activeElement, elements.get('task-description'))
})

test('网页任务中心脚本：任务流目录加载失败提示可读原因且不阻碍手填提交', async () => {
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/workflow-catalog' && call.method === 'GET') return jsonResponse(503, { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: '服务繁忙' } })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [], total: 0, counts: { total: 0, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') return jsonResponse(201, { ok: true, task: { taskId: '99999999-9999-4999-8999-999999999999', title: '手填任务', status: 'running' } })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements } = page
  await fire(elements.get('open-composer'), 'click')
  await settle()
  const info = elements.get('task-workflow-info')
  assert.equal(info.hidden, false)
  assert.match(textOf(info), /工作流清单暂不可用/)
  assert.match(textOf(info), /服务繁忙/)
  assert.ok(textOf(info).includes('手动'))
  const options = collectByTag(elements.get('task-known-workflow'), 'OPTION')
  assert.deepEqual(options.map(option => option.value), ['' ], '加载失败时仅保留不指定选项')
  elements.get('task-title').value = '手填任务'
  elements.get('task-description').value = '目录坏了也能提交。'
  elements.get('task-target-node').value = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  elements.get('task-workflow-name').value = '手填流程'
  await fire(elements.get('task-form'), 'submit')
  await settle()
  const posted = page.calls.filter(call => call.path === '/api/node-tasks').map(call => JSON.parse(call.body))
  assert.deepEqual(posted, [{ title: '手填任务', description: '目录坏了也能提交。', targetNodeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', workflowName: '手填流程' }])
  assert.equal(elements.get('global-message').hidden, false)
})

test('网页任务中心脚本：任务流目录未登录 401 时回到登录视图', async () => {
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/workflow-catalog' && call.method === 'GET') return jsonResponse(401, { ok: false, error: { code: 'LOGIN_REQUIRED', message: '请先输入访问口令' } })
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [], total: 0, counts: { total: 0, byStatus: {} }, offset: 0, limit: 200 })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  await settle()
  assert.equal(page.elements.get('login-view').hidden, false)
  assert.equal(page.elements.get('app-view').hidden, true)
  assert.equal(page.elements.get('login-error').textContent, '登录已过期，请重新输入访问口令')
})

test('真实服务：未登录访问 /api/workflow-catalog 返回 401，登录后返回目录形状', async t => {
  const h = await harness(t)
  const anonymous = await fetch(h.base + '/api/workflow-catalog')
  assert.equal(anonymous.status, 401)
  const cookie = await login(h.base)
  const data = await (await fetch(h.base + '/api/workflow-catalog', { headers: { cookie } })).json()
  assert.equal(data.ok, true)
  assert.equal(typeof data.localNodeId, 'string')
  assert.ok(Array.isArray(data.workflows))
})

test('网页任务中心脚本：模板与补充说明拼装后超过 20000 字拦截提交，恰好 20000 字可提交', async () => {
  const taskId = 'abcdef01-2345-4678-9abc-abcdef012345'
  const now = '2026-12-31T08:00:00.000Z'
  let posted = null
  let attempts = 0
  const page = await loadTaskCenter(call => {
    const pathname = new URL(call.path, 'http://localhost').pathname
    if (pathname === '/api/status') return jsonResponse(200, { authenticated: true })
    if (pathname === '/api/workflow-catalog' && call.method === 'GET') return jsonResponse(200, catalogFixture())
    if (pathname === '/api/tasks' && call.method === 'GET') return jsonResponse(200, { ok: true, tasks: [], total: 0, counts: { total: 0, byStatus: {} }, offset: 0, limit: 200 })
    if (pathname === '/api/node-tasks' && call.method === 'POST') {
      attempts++
      posted = JSON.parse(call.body)
      return jsonResponse(201, { ok: true, task: { taskId, title: posted.title, description: posted.description, status: 'running', trigger: { kind: 'web' } } })
    }
    if (pathname === '/api/tasks/' + taskId) return jsonResponse(200, { ok: true, task: { id: taskId, type: 'node', typeLabel: '通用任务', title: posted.title, status: 'running', statusLabel: '执行中', statusGroup: 'active', statusTone: 'info', origin: 'local', sourceLabel: '网页', summary: '', createdAt: now, updatedAt: now, fileCount: 0, mode: 'local', executionLabel: '本机执行', files: [], result: { summary: '' } } })
    return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到页面' } })
  })
  const { elements, document } = page
  const compose = value => ['任务输入：', '- 仓库：' + value, '- branch：main', '- 环境：staging'].join('\n') + '\n\n任务提示词：\n按流程完成发布。'
  const separator = '\n\n补充说明：\n'
  await fire(elements.get('open-composer'), 'click')
  const select = elements.get('task-known-workflow')
  select.value = '0'
  await fire(select, 'change')
  const fields = collectByTag(elements.get('task-template'), 'INPUT')
  const title = elements.get('task-title')
  const description = elements.get('task-description')
  title.value = '长描述任务'
  fields[0].value = 'x'.repeat(20001 - compose('').length)
  await fire(fields[0], 'input')
  await fire(elements.get('task-form'), 'submit')
  assert.equal(attempts, 0, '最终描述超过 20000 字时不提交')
  assert.match(elements.get('composer-error').textContent, /最终任务描述 20001 字，超过 20000 字上限/)
  assert.equal(document.activeElement, description, '超限时聚焦补充说明')
    const templateText = compose('x'.repeat(200))
    fields[0].value = 'x'.repeat(200)
    await fire(fields[0], 'input')
    const extra = 'y'.repeat(20000 - templateText.length - separator.length)
    description.value = extra
    await fire(elements.get('task-form'), 'submit')
    await settle()
    assert.equal(attempts, 1, '恰好 20000 字可提交')
    assert.equal(posted.description.length, 20000)
    assert.equal(posted.description, templateText + separator + extra, '拼装结果与统一规则一致')
})
