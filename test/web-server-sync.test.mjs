import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeService } from '../lib/node-service.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'

const log = { info() {}, warn() {}, error() {} }
const PASS1 = 'test-passphrase-123'
const PASS2 = 'test-passphrase-456'

async function freePort() {
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  return port
}

async function harness(t, { passphrase = PASS1 } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-web-sync-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const nodeService = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: [] },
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
  return { temp, nodeService, web, setPassphrase, base: () => `http://127.0.0.1:${web.boundPort}` }
}

async function get(url, cookie, authorization) {
  const response = await fetch(url, { headers: { ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) } })
  let data = null
  try { data = await response.json() } catch {}
  return { status: response.status, data }
}

async function login(base, passphrase = PASS1) {
  const response = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }) })
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie')?.split(';')[0] || ''
  assert.ok(cookie)
  return cookie
}

test('sync：非监听配置变更不重启监听，登录会话保持有效', async t => {
  const h = await harness(t)
  const cookie = await login(h.base())
  assert.equal((await get(h.base() + '/api/tasks', cookie)).status, 200)
  const serverRef = h.web.server
  const boundPort = h.web.boundPort

  await h.nodeService.saveConfigPatch({ maxFileBytes: 4096 })
  const status = await h.web.sync()
  assert.equal(status.running, true)
  assert.equal(status.error, null)
  assert.equal(h.web.server, serverRef)
  assert.equal(h.web.boundPort, boundPort)
  assert.equal((await get(h.base() + '/api/tasks', cookie)).status, 200)
})

test('sync：口令值轮换不重启监听，Bearer 实时使用新口令', async t => {
  const h = await harness(t)
  const cookie = await login(h.base())
  const serverRef = h.web.server
  const status = await h.setPassphrase(PASS2)
  assert.equal(status.running, true)
  assert.equal(h.web.server, serverRef)
  assert.equal(h.web.boundPort && status.listenPort, h.web.boundPort)
  const oldBearer = await get(h.base() + '/api/tasks', undefined, 'Bearer ' + PASS1)
  assert.equal(oldBearer.status, 401)
  const newBearer = await get(h.base() + '/api/tasks', undefined, 'Bearer ' + PASS2)
  assert.equal(newBearer.status, 200)
  assert.equal((await get(h.base() + '/api/tasks', cookie)).status, 200)
})

test('sync：直接 stop 后重新 sync 属于监听变更路径，旧会话失效', async t => {
  const h = await harness(t)
  const cookie = await login(h.base())
  const serverRef = h.web.server
  await h.web.stop()
  const status = await h.web.sync()
  assert.equal(status.running, true)
  assert.notEqual(h.web.server, serverRef)
  const fresh = await get(h.base() + '/api/tasks', cookie)
  assert.equal(fresh.status, 401)
  const freshCookie = await login(h.base())
  assert.equal((await get(h.base() + '/api/tasks', freshCookie)).status, 200)
})

test('sync：端口变更重启监听并使旧会话失效', async t => {
  const h = await harness(t)
  const port1 = await freePort()
  await h.nodeService.saveConfigPatch({ port: port1 })
  await h.web.sync()
  assert.equal(h.web.boundPort, port1)
  const cookie = await login(h.base())
  const serverRef = h.web.server

  const port2 = await freePort()
  await h.nodeService.saveConfigPatch({ port: port2 })
  const status = await h.web.sync()
  assert.equal(status.running, true)
  assert.equal(h.web.boundPort, port2)
  assert.notEqual(h.web.server, serverRef)
  assert.equal((await get(h.base() + '/api/tasks', cookie)).status, 401)
  const freshCookie = await login(h.base())
  assert.equal((await get(h.base() + '/api/tasks', freshCookie)).status, 200)
})

test('sync：监听地址变更重启监听并使旧会话失效', async t => {
  const h = await harness(t)
  const cookie = await login(h.base())
  const serverRef = h.web.server

  await h.nodeService.saveConfigPatch({ host: '::1' })
  const status = await h.web.sync()
  assert.equal(status.running, true)
  assert.equal(status.host, '::1')
  assert.notEqual(h.web.server, serverRef)
  const base6 = `http://[::1]:${h.web.boundPort}`
  assert.equal((await get(base6 + '/api/tasks', cookie)).status, 401)
  const freshCookie = await login(base6, PASS1)
  assert.equal((await get(base6 + '/api/tasks', freshCookie)).status, 200)
})

test('sync：口令移除后停机，恢复口令后重启且旧会话失效', async t => {
  const h = await harness(t)
  const cookie = await login(h.base())
  const serverRef = h.web.server

  const off = await h.setPassphrase('')
  assert.equal(off.running, false)
  assert.match(off.error, /访问口令/)
  assert.equal(h.web.server, null)

  const on = await h.setPassphrase(PASS1)
  assert.equal(on.running, true)
  assert.notEqual(h.web.server, serverRef)
  assert.equal((await get(h.base() + '/api/tasks', cookie)).status, 401)
  const freshCookie = await login(h.base())
  assert.equal((await get(h.base() + '/api/tasks', freshCookie)).status, 200)
})
