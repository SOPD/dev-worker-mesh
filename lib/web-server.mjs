import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { readWebAsset } from './web-assets.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse, sendStoredFile } from './node-http.mjs'
import { createSettingsHttpRouter } from './settings-http.mjs'
import { TaskCenter } from './task-center.mjs'

const COOKIE_NAME = 'dev_worker_mesh_web_session'
const SESSION_TTL_MS = 8 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 5 * 60 * 1000
const LOGIN_MAX_FAILURES = 5
const MAX_BODY_BYTES = 32 * 1024
const UUID_SEGMENT = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'

function digest(value) {
  return createHash('sha256').update(String(value)).digest()
}

function parseCookies(header) {
  const result = {}
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key) result[key] = value
  }
  return result
}

function isJsonContentType(req) {
  return req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0
    const chunks = []
    req.on('data', chunk => {
      if (total < 0) return
      total += chunk.length
      if (total > limit) {
        total = -1
        chunks.length = 0
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (total < 0) return
      resolve(Buffer.concat(chunks))
    })
    req.on('error', () => reject(Object.assign(new Error('请求读取失败'), { status: 400 })))
  })
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const raw = await readRawBody(req, limit)
  try {
    const value = JSON.parse(raw.toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid')
    return value
  } catch {
    throw Object.assign(new Error('请求内容不是有效 JSON 对象'), { status: 400 })
  }
}

function send(res, status, contentType, body, extraHeaders = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(payload)
}

function sendJson(res, status, value, extraHeaders = {}) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(value), extraHeaders)
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  }
}

export class WebTaskServer {
  constructor({ nodeService, getPassphrase, canBypassAccess = null, requirePassphrase = false, logger = console, auditLog = null, nodeConfiguration = null }) {
    if (!nodeService) throw new Error('WebTaskServer 需要 nodeService')
    this.nodeService = nodeService
    this.getPassphrase = getPassphrase
    this.canBypassAccess = canBypassAccess
    this.requirePassphrase = requirePassphrase
    this.logger = logger
    this.server = null
    this.boundPort = null
    this.listenConfig = null
    this.lastError = null
    this.sessions = new Map()
    this.loginFailures = new Map()
    this.nodeRouter = new NodeRequestRouter({
      nodeService,
      canAccessHuman: req => this.hasHumanAccess(req),
      logger,
    })
    this.taskCenter = new TaskCenter({ nodeService, logger })
    this.settingsRouter = nodeConfiguration ? createSettingsHttpRouter({ nodeService, nodeConfiguration, auditLog: auditLog || null, webServer: this, hasOperatorAccess: req => this.hasOperatorAccess(req), logger }) : null
  }

  async hasPassphrase() {
    return Boolean(await this.getPassphrase().catch(() => undefined))
  }

  async bypassesAccess(req) {
    if (!this.canBypassAccess) return false
    return Boolean(await Promise.resolve().then(() => this.canBypassAccess(req)).catch(() => false))
  }

  async hasHumanAccess(req) {
    if (await this.bypassesAccess(req)) return true
    const authorization = String(req?.headers?.authorization || '')
    if (authorization.startsWith('Bearer ')) {
      const provided = authorization.slice(7).trim()
      const expected = await this.getPassphrase().catch(() => undefined)
      if (expected && provided && timingSafeEqual(digest(provided), digest(expected))) return true
    }
    if (!(await this.hasPassphrase())) return !this.requirePassphrase
    return Boolean(this.sessionOf(req))
  }

  async hasOperatorAccess(req) {
    if (await this.bypassesAccess(req)) return true
    if (this.sessionOf(req)) return true
    const authorization = String(req?.headers?.authorization || '')
    if (authorization.startsWith('Bearer ')) {
      const provided = authorization.slice(7).trim()
      const expected = await this.getPassphrase().catch(() => undefined)
      if (expected && provided && timingSafeEqual(digest(provided), digest(expected))) return true
    }
    return false
  }

  async sync() {
    const nodeCfg = this.nodeService.config()
    const cfg = { enabled: nodeCfg.enabled === true, host: nodeCfg.host, port: nodeCfg.port }
    const passphrase = await this.getPassphrase().catch(() => undefined)
    const passphraseConfigured = Boolean(passphrase)
    if (this.server?.listening && this.listenConfig
      && this.listenConfig.enabled && cfg.enabled
      && this.listenConfig.host === cfg.host
      && this.listenConfig.port === cfg.port
      && this.listenConfig.passphraseConfigured === passphraseConfigured
      && (passphraseConfigured || !this.requirePassphrase)) {
      this.lastError = null
      return this.status()
    }
    await this.stop()
    this.lastError = null
    if (!cfg.enabled) return this.status()
    if (!passphrase && this.requirePassphrase) {
      this.lastError = '尚未设置访问口令，任务中心没有启动。'
      return this.status()
    }
    try {
      await this.start(cfg)
      this.listenConfig = { enabled: true, host: cfg.host, port: cfg.port, passphraseConfigured }
    } catch (error) {
      this.lastError = error?.code === 'EADDRINUSE'
        ? `端口 ${cfg.port} 已被占用，请换一个端口。`
        : error?.code === 'EACCES' || error?.code === 'EPERM'
          ? `没有权限监听 ${cfg.host}:${cfg.port}，请换一个大于 1024 的端口。`
          : `任务中心启动失败：${error?.message || error}`
      this.logger.warn?.(`[dsh-dev-worker-mesh] 任务中心启动失败：${error?.code || error?.message || error}`)
    }
    return this.status()
  }

  async start(cfg) {
    const server = createServer((req, res) => {
      this.handle(req, res).catch(error => {
        this.logger.warn?.(`[dsh-dev-worker-mesh] 任务中心请求异常：${error?.code || error?.message || 'unknown'}`)
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务内部错误' })
        else res.end()
      })
    })
    server.requestTimeout = 30 * 60 * 1000
    server.headersTimeout = 10_000
    server.keepAliveTimeout = 5_000
    await new Promise((resolve, reject) => {
      const onError = error => { server.off('listening', onListening); reject(error) }
      const onListening = () => {
        server.off('error', onError)
        server.on('error', error => { this.lastError = `任务中心错误：${error?.message || error}` })
        this.server = server
        this.boundPort = server.address().port
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(cfg.port, cfg.host)
    })
  }

  async stop() {
    this.sessions.clear()
    this.loginFailures.clear()
    this.listenConfig = null
    const server = this.server
    this.server = null
    this.boundPort = null
    if (!server) return
    await new Promise(resolve => {
      server.close(() => resolve())
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      const timer = setTimeout(resolve, 500)
      timer.unref?.()
    })
  }

  async status() {
    const cfg = this.nodeService.config()
    const passphraseConfigured = Boolean(await this.getPassphrase().catch(() => undefined))
    const running = Boolean(this.server?.listening)
    const port = this.boundPort ?? cfg.port
    const urls = running ? this.urlsFor(cfg.host, port) : []
    return {
      enabled: cfg.enabled === true,
      publicAccess: !passphraseConfigured,
      host: cfg.host,
      port: cfg.port,
      listenPort: port,
      running,
      passphraseConfigured,
      error: this.lastError,
      urls,
      localUrl: running ? `http://127.0.0.1:${port}/` : null,
    }
  }

  urlsFor(host, port) {
    const urls = []
    if (host === '127.0.0.1' || host === '::1') return [`http://127.0.0.1:${port}/`]
    if (host === '0.0.0.0' || host === '::') {
      for (const addresses of Object.values(networkInterfaces())) {
        for (const address of addresses ?? []) {
          if (address.family === 'IPv4' && !address.internal) urls.push(`http://${address.address}:${port}/`)
        }
      }
      return [...new Set(urls)]
    }
    return [host.includes(':') ? `http://[${host}]:${port}/` : `http://${host}:${port}/`]
  }

  async verifyPassphrase(input) {
    const expected = await this.getPassphrase()
    if (!expected) return false
    return timingSafeEqual(digest(input), digest(expected))
  }

  clientIp(req) {
    return req.socket.remoteAddress || 'unknown'
  }

  pruneList(map, ip, windowMs, now = Date.now()) {
    const list = (map.get(ip) ?? []).filter(time => now - time < windowMs)
    if (list.length) map.set(ip, list)
    else map.delete(ip)
    return list
  }

  loginBlocked(ip) {
    return this.pruneList(this.loginFailures, ip, LOGIN_WINDOW_MS).length >= LOGIN_MAX_FAILURES
  }

  createSession(req) {
    const token = randomBytes(32).toString('base64url')
    this.sessions.set(digest(token).toString('hex'), { expiresAt: Date.now() + SESSION_TTL_MS, ip: this.clientIp(req) })
    if (this.sessions.size > 200) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined) this.sessions.delete(oldest)
    }
    return token
  }

  sessionOf(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME]
    if (!token) return null
    const key = digest(token).toString('hex')
    const session = this.sessions.get(key)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(key)
      return null
    }
    return { key, session }
  }

  async handle(req, res) {
    for (const [name, value] of Object.entries(securityHeaders())) res.setHeader(name, value)
    let url
    try { url = new URL(req.url || '/', 'http://localhost') } catch { sendJson(res, 400, { ok: false, error: '无效的请求地址' }); return }
    const path = url.pathname
    if (this.nodeRouter) {
      try {
        if (await this.nodeRouter.handle(req, res)) return
      } catch (error) {
        const mapped = nodeRequestErrorResponse(error)
        sendJson(res, mapped.status, { ok: false, error: { code: mapped.code, message: mapped.message } })
        return
      }
    }
    if (this.settingsRouter) {
      try {
        if (await this.settingsRouter.handle(req, res)) return
      } catch (error) {
        this.logger.warn?.('[dsh-dev-worker-mesh] 设置请求异常：' + (error?.code || error?.message || error))
        if (!res.headersSent) sendJson(res, 500, { error: { code: 'SETTINGS_INTERNAL', message: '设置请求处理失败。' } })
        else res.end()
        return
      }
    }
    if (req.method === 'POST' && path === '/api/logout') {
      const session = this.sessionOf(req)
      if (session) this.sessions.delete(session.key)
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': COOKIE_NAME + '=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' })
      return
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const taskPage = path === '/' || path === '/tasks' || new RegExp(`^/tasks/${UUID_SEGMENT}/?$`, 'i').test(path)
      if (taskPage) return send(res, 200, 'text/html; charset=utf-8', readWebAsset('html'))
      if (path === '/app.css') return send(res, 200, 'text/css; charset=utf-8', readWebAsset('css'))
      if (path === '/app.js') return send(res, 200, 'text/javascript; charset=utf-8', readWebAsset('js'))
      if (path === '/settings') return send(res, 200, 'text/html; charset=utf-8', readWebAsset('settingsHtml'))
      if (path === '/settings.css') return send(res, 200, 'text/css; charset=utf-8', readWebAsset('settingsCss'))
      if (path === '/settings.js') return send(res, 200, 'text/javascript; charset=utf-8', readWebAsset('settingsJs'))
      if (path === '/favicon.ico') return send(res, 204, 'image/x-icon', Buffer.alloc(0))
      if (path === '/api/status') {
        if (!(await this.hasHumanAccess(req))) return sendJson(res, 200, { authenticated: false })
        if (!this.server?.listening) return sendJson(res, 200, { authenticated: false })
        return sendJson(res, 200, { authenticated: true })
      }
      if (path === '/api/tasks') {
        if (!(await this.hasHumanAccess(req))) return sendJson(res, 401, { ok: false, error: '请先输入访问口令' })
        const limitParam = url.searchParams.get('limit')
        const offsetParam = url.searchParams.get('offset')
        const result = await this.taskCenter.list({
          q: url.searchParams.get('q') || '',
          type: url.searchParams.get('type') || 'all',
          status: url.searchParams.get('status') || 'all',
          limit: limitParam === null ? undefined : Number(limitParam),
          offset: offsetParam === null ? 0 : Number(offsetParam),
        })
        return sendJson(res, 200, { ok: true, ...result })
      }
      const fileMatch = path.match(/^\/api\/tasks\/([^/]+)\/files\/([^/]+)$/)
      if (fileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!(await this.hasHumanAccess(req))) return sendJson(res, 401, { ok: false, error: '请先输入访问口令' })
        try {
          const file = await this.taskCenter.resolveFile(decodeURIComponent(fileMatch[1]), decodeURIComponent(fileMatch[2]))
          await sendStoredFile(req, res, file)
        } catch (error) {
          if (error?.status === 404) return sendJson(res, 404, { ok: false, error: { code: error.code || 'FILE_NOT_FOUND', message: error.message } })
          throw error
        }
        return
      }
      const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/)
      if (taskMatch && req.method === 'GET') {
        if (!(await this.hasHumanAccess(req))) return sendJson(res, 401, { ok: false, error: '请先输入访问口令' })
        try {
          const task = await this.taskCenter.get(decodeURIComponent(taskMatch[1]))
          return sendJson(res, 200, { ok: true, task })
        } catch (error) {
          if (error?.status === 404) return sendJson(res, 404, { ok: false, error: { code: error.code || 'TASK_NOT_FOUND', message: error.message } })
          throw error
        }
      }
    }
    if (req.method === 'POST' && path === '/api/login') {
      if (!isJsonContentType(req)) { sendJson(res, 415, { ok: false, error: '请求格式必须是 JSON' }); return }
      if (!(await this.hasPassphrase())) {
        sendJson(res, 200, { ok: true, public: true })
        return
      }
      const ip = this.clientIp(req)
      if (this.loginBlocked(ip)) {
        sendJson(res, 429, { ok: false, error: '口令尝试过于频繁，请稍后再试' })
        return
      }
      let body
      try { body = await readJsonBody(req) } catch (error) { sendJson(res, error.status || 400, { ok: false, error: error.message }); return }
      const provided = typeof body.passphrase === 'string' ? body.passphrase : ''
      if (!(await this.verifyPassphrase(provided))) {
        const failures = this.pruneList(this.loginFailures, ip, LOGIN_WINDOW_MS)
        failures.push(Date.now())
        this.loginFailures.set(ip, failures)
        sendJson(res, 401, { ok: false, error: '口令不正确' })
        return
      }
      this.loginFailures.delete(ip)
      const token = this.createSession(req)
      const maxAge = Math.floor(SESSION_TTL_MS / 1000)
      sendJson(res, 200, { ok: true }, {
        'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`,
      })
      return
    }
    sendJson(res, 404, { ok: false, error: '未找到页面' })
  }
}
