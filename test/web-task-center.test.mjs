import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  assert.equal(html.includes('工作流'), false)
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
  assert.equal(appText.includes('工作流'), false)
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

test('TC-4 登录后网页任务中心可查看节点任务与详情并下载文件', async t => {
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

  const legacy = await fetch(h.base + '/api/tasks/BF-20261223-002', { headers })
  assert.equal(legacy.status, 404)
  assert.equal((await legacy.json()).error.code, 'TASK_NOT_FOUND')
  assert.equal((await fetch(h.base + '/api/tasks/' + task.taskId + '/files/not-a-file', { headers })).status, 404)
  assert.equal(JSON.stringify(detail).includes(h.temp), false)
})

test('TC-5 网页任务中心单页与节点任务路径深链使用同一页面', async t => {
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
