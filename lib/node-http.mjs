import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { PROTOCOL_VERSION } from './node-service.mjs'

const MAX_JSON_BYTES = 1024 * 1024
const MAX_DISCOVERY_JSON_BYTES = 24 * 1024 * 1024
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cache-control': 'no-store',
  }
}
function sendJson(res, status, value, extra = {}) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, ...securityHeaders(), ...extra })
  res.end(body)
}
async function readJsonBody(req, limit = MAX_JSON_BYTES) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw Object.assign(new Error('请求体过大'), { code: 'BODY_TOO_LARGE', status: 413 })
    chunks.push(chunk)
  }
  if (!total) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('请求体不是有效 JSON'), { code: 'BAD_JSON', status: 400 }) }
}
function contentDisposition(name) {
  const fallback = String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(String(name || 'file'))}`
}
function bearerToken(req) {
  const match = /^Bearer\s+(.+)$/i.exec(String(req?.headers?.authorization || '').trim())
  return match ? match[1].trim() : ''
}
export async function sendStoredFile(req, res, file) {
  const info = await stat(file.path)
  let start = 0
  let end = info.size - 1
  let status = 200
  const range = req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim())
    if (!match) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}`, ...securityHeaders() })
      res.end()
      return
    }
    if (match[1] && match[2]) { start = Number(match[1]); end = Number(match[2]) }
    else if (match[1]) { start = Number(match[1]); end = info.size - 1 }
    else if (match[2]) { start = Math.max(0, info.size - Number(match[2])); end = info.size - 1 }
    else { res.writeHead(416, { 'content-range': `bytes */${info.size}`, ...securityHeaders() }); res.end(); return }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= info.size) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}`, ...securityHeaders() })
      res.end()
      return
    }
    end = Math.min(end, info.size - 1)
    status = 206
  }
  const headers = {
    'content-type': file.mediaType || 'application/octet-stream',
    'content-length': Math.max(0, end - start + 1),
    'content-disposition': contentDisposition(file.name),
    'accept-ranges': 'bytes',
    ...securityHeaders(),
  }
  if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${info.size}`
  res.writeHead(status, headers)
  if (req.method === 'HEAD' || info.size === 0) { res.end(); return }
  await pipeline(createReadStream(file.path, { start, end }), res)
}

export class NodeRequestRouter {
  constructor({ nodeService, canAccessHuman = async () => true, logger = console } = {}) {
    if (!nodeService) throw new Error('NodeRequestRouter 需要 nodeService')
    this.nodeService = nodeService
    this.canAccessHuman = canAccessHuman
    this.logger = logger
  }

  denyNodeAuth(res, result = {}) {
    sendJson(res, result.status || 401, { ok: false, error: { code: result.code || 'NODE_AUTH_REQUIRED', message: result.message || '需要节点访问凭据。' } })
    return true
  }

  async authenticatePeerRequest(req) {
    return this.nodeService.authenticatePeerCredential(bearerToken(req), String(req?.headers?.['x-node-id'] || ''))
  }

  async handle(req, res) {
    let url
    try { url = new URL(req.url || '/', 'http://localhost') } catch { sendJson(res, 400, { ok: false, error: { code: 'BAD_URL', message: '无效请求地址' } }); return true }
    const method = req.method || 'GET'
    const path = url.pathname
    if (path.startsWith('/api/node/v1/') && this.nodeService.isIpBlocked(req?.socket?.remoteAddress)) {
      sendJson(res, 403, { ok: false, error: { code: 'NODE_BLOCKED', message: '当前来源已被本节点屏蔽。' } })
      return true
    }
    const humanRoute = (path.startsWith('/tasks/') && path.includes('/files/')) || path === '/api/node-tasks' || path.startsWith('/api/node-tasks/') || path === '/api/workflow-catalog'
    if (humanRoute && !(await this.canAccessHuman(req))) {
      return sendJson(res, 401, { ok: false, error: { code: 'LOGIN_REQUIRED', message: '请先输入访问口令' } })
    }

    if (method === 'GET' && path === '/api/node-tasks') return sendJson(res, 200, { ok: true, tasks: await this.nodeService.listTasks() })
    if (method === 'GET' && path === '/api/workflow-catalog') return sendJson(res, 200, { ok: true, ...(await this.nodeService.taskWorkflowCatalog()) })
    if (method === 'POST' && path === '/api/node-tasks') {
      const body = await readJsonBody(req)
      const task = await this.nodeService.createTask(body, { trigger: { kind: 'web' } })
      return sendJson(res, 201, { ok: true, task })
    }
    let match = path.match(/^\/api\/node-tasks\/([0-9a-f-]{36})$/)
    if (match && method === 'GET') {
      const task = this.nodeService.getTask(match[1])
      if (!task) return sendJson(res, 404, { ok: false, error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
      return sendJson(res, 200, { ok: true, task })
    }
    match = path.match(/^\/api\/node-tasks\/([0-9a-f-]{36})\/files$/)
    if (match && method === 'PUT') {
      const taskId = match[1]; const name = url.searchParams.get('name') || req.headers['x-file-name'] || 'upload.bin'
      const file = await this.nodeService.saveFileStream(taskId, { name, role: 'input', mediaType: req.headers['content-type'] || 'application/octet-stream', stream: req, maxBytes: this.nodeService.config().maxFileBytes })
      return sendJson(res, 201, { ok: true, file })
    }
    match = path.match(/^\/tasks\/([0-9a-f-]{36})\/files\/([0-9a-f-]{36})$/)
    if (match && (method === 'GET' || method === 'HEAD')) {
      const file = this.nodeService.getFile(match[1], match[2]); await sendStoredFile(req, res, file); return true
    }

    if (method === 'GET' && path === '/api/node/v1/identity') {
      const fromNodeId = await this.authenticatePeerRequest(req)
      if (!fromNodeId) return this.denyNodeAuth(res, { code: 'NODE_AUTH_INVALID', message: '节点关联凭据无效或缺失。' })
      this.nodeService.assertNodeNotBlocked(fromNodeId)
      return sendJson(res, 200, { nodeId: this.nodeService.nodeId, baseUrl: this.nodeService.config().publicBaseUrl, protocolVersion: PROTOCOL_VERSION, ...this.nodeService.nodeSummaryFor(fromNodeId) })
    }
    if (method === 'POST' && path === '/api/node/v1/discovery') {
      const fromNodeId = await this.authenticatePeerRequest(req)
      if (!fromNodeId) return this.denyNodeAuth(res, { code: 'NODE_AUTH_INVALID', message: '节点关联凭据无效或缺失。' })
      const body = await readJsonBody(req, MAX_DISCOVERY_JSON_BYTES)
      const result = await this.nodeService.handleDiscovery(body, { callerNodeId: fromNodeId })
      return sendJson(res, 200, result)
    }
    if (method === 'POST' && path === '/api/node/v1/peers/join') {
      if (!(await this.nodeService.verifyLinkToken(bearerToken(req)))) return this.denyNodeAuth(res, { code: 'NODE_AUTH_INVALID', message: '节点互联口令无效或缺失。' })
      const result = await this.nodeService.handlePeerJoin(await readJsonBody(req), { remoteIp: String(req?.socket?.remoteAddress || '') })
      return sendJson(res, 200, result)
    }
    if (method === 'POST' && path === '/api/node/v1/offers') {
      const fromNodeId = await this.authenticatePeerRequest(req)
      if (!fromNodeId) return this.denyNodeAuth(res, { code: 'NODE_AUTH_INVALID', message: '节点关联凭据无效或缺失。' })
      const result = await this.nodeService.handleOffer(await readJsonBody(req), { fromNodeId }); return sendJson(res, 200, result)
    }
    match = path.match(/^\/api\/node\/v1\/tasks\/([0-9a-f-]{36})$/)
    if (match && method === 'GET') {
      const auth = await this.nodeService.checkAttemptCredential(match[1], bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      this.nodeService.assertNodeNotBlocked(auth.grantedNodeId)
      const task = this.nodeService.getTask(match[1]); if (!task) return sendJson(res, 404, { ok: false, error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
      return sendJson(res, 200, { ok: true, task })
    }
    match = path.match(/^\/api\/node\/v1\/tasks\/([0-9a-f-]{36})\/accept$/)
    if (match && method === 'POST') {
      const body = await readJsonBody(req)
      const auth = await this.nodeService.checkOfferCredential(match[1], String(body.attemptId || ''), bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      const result = await this.nodeService.handleAccept(match[1], body); return sendJson(res, 200, result)
    }
    match = path.match(/^\/api\/node\/v1\/tasks\/([0-9a-f-]{36})\/reject$/)
    if (match && method === 'POST') {
      const body = await readJsonBody(req)
      const auth = await this.nodeService.checkOfferCredential(match[1], String(body.attemptId || ''), bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      const result = await this.nodeService.handleDiagnosticRejection(match[1], body)
      return sendJson(res, 200, result)
    }
    match = path.match(/^\/api\/node\/v1\/tasks\/([0-9a-f-]{36})\/result$/)
    if (match && method === 'POST') {
      const auth = await this.nodeService.checkAttemptCredential(match[1], bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      this.nodeService.assertNodeNotBlocked(auth.grantedNodeId)
      const body = await readJsonBody(req)
      const result = await this.nodeService.handleResult(match[1], { ...body, attemptId: auth.attemptId, nodeId: auth.grantedNodeId }); return sendJson(res, 200, result)
    }
    match = path.match(/^\/api\/node\/v1\/tasks\/([0-9a-f-]{36})\/files\/([0-9a-f-]{36})$/)
    if (match && (method === 'GET' || method === 'HEAD')) {
      const auth = await this.nodeService.checkAttemptCredential(match[1], bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      this.nodeService.assertNodeNotBlocked(auth.grantedNodeId)
      const file = this.nodeService.getFile(match[1], match[2]); await sendStoredFile(req, res, file); return true
    }
    if (match && method === 'PUT') {
      const taskId = match[1]; const fileId = match[2]
      const auth = await this.nodeService.checkAttemptCredential(taskId, bearerToken(req))
      if (!auth.ok) return this.denyNodeAuth(res, auth)
      this.nodeService.assertNodeNotBlocked(auth.grantedNodeId)
      this.nodeService.assertUploadGrant(taskId, auth.attemptId, auth.grantedNodeId)
      const role = url.searchParams.get('role') === 'input' ? 'input' : 'output'
      const name = url.searchParams.get('name') || req.headers['x-file-name'] || 'artifact.bin'
      const file = await this.nodeService.saveFileStream(taskId, { fileId, name, role, mediaType: req.headers['content-type'] || 'application/octet-stream', stream: req, maxBytes: this.nodeService.config().maxFileBytes, expectedSha256: req.headers['x-content-sha256'] })
      return sendJson(res, 201, { ok: true, file })
    }
    return false
  }
}

export function nodeRequestErrorResponse(error) {
  return { status: Number(error?.status) || 400, code: error?.code || 'NODE_REQUEST_FAILED', message: String(error?.message || error) }
}
export { sendJson, readJsonBody }
