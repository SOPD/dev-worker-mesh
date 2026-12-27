import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { NodeService } from '../lib/node-service.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'
import { createNodeTaskToolDefinitions } from '../lib/node-tools.mjs'

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

async function harness(t, { passphrase = '' } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-node-service-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: ['probe', 'file-echo'] },
  })
  await node.init()
  let currentPassphrase = passphrase
  const web = new WebTaskServer({
    nodeService: node,
    getPassphrase: async () => currentPassphrase || undefined,
    logger: { info() {}, warn() {} },
  })
  const setPassphrase = async value => {
    currentPassphrase = value
    return web.sync()
  }
  await web.sync()
  const base = `http://127.0.0.1:${web.boundPort}`
  await node.setPublicBaseUrl(base)
  t.after(() => web.stop())
  return { temp, node, web, base, setPassphrase }
}

test('探针任务创建 UUID 目录并返回配置文本', async t => {
  const h = await harness(t)
  const created = await h.node.createTask({
    title: 'helloword',
    description: '接受探测指令 探测回复 好',
    workflow: 'probe',
    probeReply: '好',
  })
  assert.match(created.taskId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  const task = await h.node.waitForTask(created.taskId, { timeoutMs: 3000 })
  assert.equal(task.status, 'succeeded')
  assert.equal(task.result.summary, '好')
  const dir = join(h.node.rootDir, 'tasks', created.taskId)
  for (const name of ['task.json', 'state.json', 'input', 'output', 'workspace', 'tmp']) {
    assert.equal(await exists(join(dir, name)), true, `缺少 ${name}`)
  }
  const detail = await fetch(`${h.base}/api/tasks/${created.taskId}`)
  assert.equal(detail.status, 200)
  const body = await detail.json()
  assert.equal(body.task.title, 'helloword')
  assert.equal(body.task.status, 'succeeded')
  assert.equal(body.task.result.summary, '好')
  const page = await fetch(`${h.base}/tasks/${created.taskId}`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /任务中心/)
})

test('任务文件支持流式上传、Range 下载和污点文件名隔离', async t => {
  const h = await harness(t)
  const created = await h.node.createTask({ title: '文件任务', description: '接收文件', workflow: 'probe', probeReply: '已完成' })
  const bytes = Buffer.from('0123456789abcdef')
  const upload = await fetch(`${h.base}/api/node-tasks/${created.taskId}/files?name=${encodeURIComponent('..\\截图 1.bin')}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  })
  assert.equal(upload.status, 201)
  const u = await upload.json()
  assert.equal(u.ok, true)
  assert.equal(u.file.name, '截图 1.bin')
  assert.equal(u.file.size, bytes.length)
  const stored = h.node.getFile(created.taskId, u.file.fileId)
  const rel = relative(join(h.node.rootDir, 'tasks', created.taskId), resolve(stored.path))
  assert.equal(rel.startsWith('..'), false)
  assert.equal(rel.includes('截图 1.bin'), false)

  const range = await fetch(`${h.base}/tasks/${created.taskId}/files/${u.file.fileId}`, { headers: { range: 'bytes=2-5' } })
  assert.equal(range.status, 206)
  assert.equal(Buffer.from(await range.arrayBuffer()).toString(), '2345')
})

test('任务页面展示文件清单和下载入口', async t => {
  const h = await harness(t)
  const created = await h.node.createTask({ title: '页面任务', description: '输出一个文件', workflow: 'probe', probeReply: '文件已生成' })
  await fetch(`${h.base}/api/node-tasks/${created.taskId}/files?name=report.txt`, { method: 'PUT', body: Buffer.from('report-body') })
  await h.node.waitForTask(created.taskId, { timeoutMs: 3000 })
  const detail = await (await fetch(`${h.base}/api/tasks/${created.taskId}`)).json()
  assert.equal(detail.task.files.length, 1)
  assert.equal(detail.task.files[0].name, 'report.txt')
  assert.match(detail.task.files[0].downloadPath, new RegExp(`/api/tasks/${created.taskId}/files/`))
  const html = await (await fetch(`${h.base}/tasks/${created.taskId}`)).text()
  assert.match(html, /任务中心/)
  assert.match(html, /app\.js/)
})

test('访问口令可选：无口令公开，有口令后数据接口要求登录', async t => {
  const h = await harness(t)
  assert.equal((await fetch(`${h.base}/api/tasks`)).status, 200)

  const status = await h.setPassphrase('secret-pass-123')
  assert.equal(status.passphraseConfigured, true)
  const publicBase = `http://127.0.0.1:${h.web.boundPort}`
  await h.node.setPublicBaseUrl(publicBase)

  const denied = await fetch(`${publicBase}/api/tasks`)
  assert.equal(denied.status, 401)
  const login = await fetch(`${publicBase}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase: 'secret-pass-123' }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie)
  const allowed = await fetch(`${publicBase}/api/tasks`, { headers: { cookie } })
  assert.equal(allowed.status, 200)
})

test('DSH 工具与 QQ 探测入口复用同一节点任务服务', async t => {
  const h = await harness(t)
  const tools = createNodeTaskToolDefinitions(h.node)
  const submit = tools.find(item => item.name === 'dev_worker_task_submit')
  assert.ok(submit)
  const viaTool = await submit.execute({ title: 'helloword', description: '探测', workflow: 'probe', probeReply: '好' }, {})
  assert.equal(viaTool.ok, true)
  assert.equal(viaTool.reply, '好')
  assert.ok(h.node.getTask(viaTool.taskId))

  const viaQQ = await h.node.handleInboundMessage({
    content: '发起一次 dev-worker 探测',
    appId: 'qq-main',
    scope: 'c2c',
    targetId: 'user-1',
    senderId: 'user-1',
  })
  assert.equal(viaQQ.claimed, true)
  assert.match(viaQQ.reply, /任务/)
  assert.match(viaQQ.reply, /好/)
  assert.equal((await h.node.listTasks()).length, 2)
})

test('waitForTask 只在目标任务终态写入磁盘后返回', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-node-terminal-write-'))
  const node = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: ['work'] },
    logger: { info() {}, warn() {} },
  })
  await node.init()
  t.after(async () => {
    await node.dispose()
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  node.fitAssessor = async () => { throw Object.assign(new Error('模型超时'), { code: 'FIT_ASSESSMENT_FAILED' }) }
  let releaseWrite
  const writeGate = new Promise(resolve => { releaseWrite = resolve })
  let delayed = false
  const writeTaskJson = node.writeTaskJson.bind(node)
  node.writeTaskJson = async (file, data) => {
    if (!delayed && file.endsWith('state.json') && data?.status === 'failed') {
      delayed = true
      await writeGate
    }
    return writeTaskJson(file, data)
  }

  const created = await node.createTask({ title: '终态写入', description: '等待终态落盘' })
  let resolved = false
  const waiting = node.waitForTask(created.taskId, { timeoutMs: 2000 })
  waiting.then(() => { resolved = true }, () => { resolved = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(delayed, true)
  assert.equal(resolved, false)

  releaseWrite()
  const task = await waiting
  const stored = JSON.parse(await readFile(join(node.tasksDir, created.taskId, 'state.json'), 'utf8'))
  assert.equal(task.status, 'failed')
  assert.equal(stored.status, 'failed')
})
