import { sendJson } from './node-http.mjs'
import { configHash } from './util.mjs'

const MAX_JSON_BYTES = 1024 * 1024
const SESSION_COOKIE = 'dev_worker_mesh_web_session'

function fail(code, message, status) { return Object.assign(new Error(message), { code, status }) }

function failureOf(error) {
  const status = Number(error?.status) || 400
  const code = String(error?.code || 'SETTINGS_ERROR')
  const message = String(error?.message || error || '设置请求处理失败。')
  return { status, body: { error: { code, message } } }
}

function sameOrigin(req) {
  const host = String(req.headers?.host || '').trim().toLowerCase()
  const raw = String(req.headers?.origin || '').trim()
  if (!raw) return true
  try { return String(new URL(raw).host || '').toLowerCase() === host } catch { return false }
}

function writeRequestAllowed(req) {
  const site = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase()
  if (site && site !== 'same-origin' && site !== 'none') return false
  return sameOrigin(req)
}

async function readBoundedBody(req, limit) {
  const chunks = []
  let total = 0
  let over = false
  for await (const chunk of req) {
    total += chunk.length
    if (over) continue
    if (total > limit) { over = true; chunks.length = 0; continue }
    chunks.push(chunk)
  }
  return { over, buffer: Buffer.concat(chunks) }
}

async function readJsonBounded(req, limit) {
  const { over, buffer } = await readBoundedBody(req, limit)
  if (over) throw fail('BODY_TOO_LARGE', '请求体过大。', 413)
  if (!buffer.length) return {}
  try { return JSON.parse(buffer.toString('utf8')) } catch { throw fail('BAD_JSON', '请求体不是有效 JSON。', 400) }
}

function errorText(error) { return String(error?.code || error?.message || error || 'unknown').slice(0, 200) }

function contentPending(applied, desired) {
  if (!applied || !desired) return true
  return configHash({ ...desired, revision: 0 }) !== configHash({ ...applied, revision: 0 })
}

export function createSettingsHttpRouter({ nodeService, nodeConfiguration, auditLog = null, webServer, hasOperatorAccess = async () => false, logger = console } = {}) {
  if (!nodeService || !nodeConfiguration || !webServer) throw new Error('设置路由需要 nodeService、nodeConfiguration 和 webServer')
  const actor = { via: 'web', principal: 'node-operator' }

  function audit(action, params) {
    try { auditLog?.audit?.(actor, action, params ? { params } : {}) } catch (error) { logger?.warn?.('[dsh-dev-worker-mesh] 设置审计写入失败：' + errorText(error)) }
  }

  async function audited(action, safe, fn) {
    try {
      const value = await fn()
      audit(action, { ...safe, ok: true })
      return value
    } catch (error) {
      audit(action, { ...safe, ok: false, error: errorText(error) })
      throw error
    }
  }

  async function overview() {
    const view = await nodeConfiguration.nodeView()
    const listener = await webServer.status()
    const applied = view?.applied && typeof view.applied === 'object' ? view.applied : {}
    const desired = view?.desired && typeof view.desired === 'object' ? view.desired : {}
    return {
      node: { id: view?.nodeId ?? null, name: applied.name ?? '' },
      listener: {
        host: listener?.host ?? applied.host ?? null,
        port: listener?.listenPort ?? listener?.port ?? applied.port ?? null,
        running: listener?.running === true,
        urls: Array.isArray(listener?.urls) ? listener.urls : [],
        localUrl: listener?.localUrl ?? null,
        error: listener?.error ?? null,
      },
      config: { desiredRevision: desired.revision ?? null, appliedRevision: applied.revision ?? null, pending: contentPending(applied, desired) },
      tokenConfigured: view?.tokenConfigured === true,
      linkTokenConfigured: view?.linkTokenConfigured === true,
    }
  }

  async function rollbackTo(baseline, expectRevision) {
    try {
      const current = nodeConfiguration.state?.node?.desired?.revision
      if (expectRevision !== undefined && current !== expectRevision) {
        logger?.warn?.('[dsh-dev-worker-mesh] 监听配置回滚已跳过：配置已被其他操作更新。')
        audit('listener.rollback', { ok: false, stage: 'conflict' })
        return
      }
      await nodeConfiguration.saveDesired(structuredClone(baseline), { expectedRevision: current })
    } catch (error) { logger?.warn?.('[dsh-dev-worker-mesh] 监听配置回滚失败：' + errorText(error)) }
  }

  async function applyListener(baseline, savedRevision, host, port) {
    try {
      await nodeConfiguration.apply({ expectedRevision: savedRevision })
      audit('listener.apply', { ok: true, host, port })
    } catch (error) {
      if (String(error?.code || '') === 'CONFIG_CONFLICT') {
        logger?.warn?.('[dsh-dev-worker-mesh] 监听变更未应用：配置已被其他操作更新。')
        audit('listener.apply', { ok: false, stage: 'conflict', host, port })
        return
      }
      await rollbackTo(baseline, savedRevision)
      audit('listener.apply', { ok: false, host, port, error: errorText(error) })
      logger?.warn?.('[dsh-dev-worker-mesh] 监听变更应用失败：' + errorText(error))
    }
  }

  async function changeListener(req, res) {
    const body = await readJsonBounded(req, MAX_JSON_BYTES)
    const host = typeof body.host === 'string' ? body.host.trim() : ''
    const port = Number(body.port)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      audit('listener.change', { ok: false, stage: 'input' })
      throw fail('LISTENER_INPUT_INVALID', '监听地址必填，端口必须是 1-65535 的整数。', 400)
    }
    const applied = structuredClone(nodeConfiguration.state?.node?.applied ?? null)
    const desired = structuredClone(nodeConfiguration.state?.node?.desired ?? null)
    if (!applied || !desired) throw fail('CONFIG_UNAVAILABLE', '节点配置不可用。', 503)
    if (contentPending(applied, desired)) {
      audit('listener.change', { ok: false, stage: 'pending' })
      throw fail('CONFIG_PENDING', '存在未应用的配置变更，请先应用或放弃后再修改监听。', 409)
    }
    const baseline = structuredClone(desired)
    const candidate = { ...desired, host, port }
    let savedRevision = null
    try {
      const savedView = await nodeConfiguration.saveDesired(candidate, { expectedRevision: desired.revision })
      savedRevision = Number.isInteger(savedView?.desired?.revision) ? savedView.desired.revision : nodeConfiguration.state?.node?.desired?.revision
    } catch (error) {
      audit('listener.change', { ok: false, stage: 'save', host, port, error: errorText(error) })
      throw error
    }
    if (!Number.isInteger(savedRevision)) {
      audit('listener.change', { ok: false, stage: 'save', host, port, code: 'CONFIG_UNAVAILABLE' })
      throw fail('CONFIG_UNAVAILABLE', '保存后无法读取配置修订，监听变更已取消。', 503)
    }
    if (nodeConfiguration.state?.node?.desired?.revision !== savedRevision) {
      audit('listener.change', { ok: false, stage: 'conflict', host, port })
      throw fail('CONFIG_CONFLICT', '配置已被其他操作更新，监听变更已取消，请重新提交。', 409)
    }
    res.on('finish', () => { void applyListener(baseline, savedRevision, host, port) })
    sendJson(res, 202, { accepted: true, listener: { host, port } })
  }

  async function rotateAccessToken(req, res) {
    const body = await readJsonBounded(req, MAX_JSON_BYTES)
    if (body.confirm !== true) {
      audit('access.token.rotate', { ok: false, stage: 'confirm' })
      throw fail('CONFIRM_REQUIRED', '必须确认后才能轮换访问口令。', 400)
    }
    const result = await audited('access.token.rotate', {}, () => nodeConfiguration.rotateAccessToken())
    webServer.sessions.clear()
    sendJson(res, 200, { token: result?.token ?? '' }, { 'Set-Cookie': SESSION_COOKIE + '=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' })
  }

  async function revealAccessToken(req, res) {
    await readJsonBounded(req, MAX_JSON_BYTES)
    const token = await audited('access.token.reveal', {}, async () => {
      const value = await nodeConfiguration.getAccessToken()
      if (!value) throw fail('ACCESS_TOKEN_MISSING', '当前没有可显示的访问口令。', 404)
      return value
    })
    sendJson(res, 200, { token })
  }

  async function revealLinkToken(req, res) {
    await readJsonBounded(req, MAX_JSON_BYTES)
    const token = await audited('link.token.reveal', {}, async () => {
      const value = await nodeConfiguration.getLinkToken()
      if (!value) throw fail('LINK_TOKEN_MISSING', '尚未生成节点互联口令。', 404)
      return value
    })
    sendJson(res, 200, { token })
  }

  async function rotateLinkToken(req, res) {
    const body = await readJsonBounded(req, MAX_JSON_BYTES)
    if (body.confirm !== true) {
      audit('link.token.rotate', { ok: false, stage: 'confirm' })
      throw fail('CONFIRM_REQUIRED', '必须确认后才能轮换互联口令。', 400)
    }
    const result = await audited('link.token.rotate', {}, () => nodeConfiguration.rotateLinkToken())
    sendJson(res, 200, { token: result?.token ?? '' })
  }

  async function handle(req, res) {
    let url
    try { url = new URL(req.url || '/', 'http://localhost') } catch { return false }
    const path = url.pathname
    if (path !== '/api/settings' && !path.startsWith('/api/settings/')) return false
    try {
      if (!(await hasOperatorAccess(req))) throw fail('LOGIN_REQUIRED', '请先输入访问口令登录。', 401)
      const method = String(req.method || '').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD' && !writeRequestAllowed(req)) throw fail('ORIGIN_REJECTED', '来自其他站点的设置请求被拒绝。', 403)
      if (method === 'GET' && path === '/api/settings/overview') { sendJson(res, 200, await overview()); return true }
      if (method === 'POST' && path === '/api/settings/listener') { await changeListener(req, res); return true }
      if (method === 'POST' && path === '/api/settings/access-token/rotate') { await rotateAccessToken(req, res); return true }
      if (method === 'POST' && path === '/api/settings/access-token/reveal') { await revealAccessToken(req, res); return true }
      if (method === 'POST' && path === '/api/settings/link-token/reveal') { await revealLinkToken(req, res); return true }
      if (method === 'POST' && path === '/api/settings/link-token/rotate') { await rotateLinkToken(req, res); return true }
      if (method === 'GET' && path === '/api/settings/peers') { sendJson(res, 200, { peers: await nodeService.peersView() }); return true }
      if (method === 'POST' && path === '/api/settings/peers') {
        const body = await readJsonBounded(req, MAX_JSON_BYTES)
        const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl : ''
        const linkToken = typeof body.linkToken === 'string' ? body.linkToken : ''
        const peer = await audited('peer.add', {}, () => nodeService.addPeer(baseUrl, linkToken))
        sendJson(res, 200, { peer })
        return true
      }
      let match = path.match(/^\/api\/settings\/peers\/([^/]+)\/test$/)
      if (match && method === 'POST') {
        const nodeId = decodeURIComponent(match[1])
        const peer = await audited('peer.test', { nodeId }, () => nodeService.testPeer(nodeId))
        sendJson(res, 200, { peer })
        return true
      }
      match = path.match(/^\/api\/settings\/peers\/([^/]+)\/remove$/)
      if (match && method === 'POST') {
        const nodeId = decodeURIComponent(match[1])
        await readJsonBounded(req, MAX_JSON_BYTES)
        await audited('peer.remove', { nodeId }, () => nodeService.removePeer(nodeId))
        sendJson(res, 200, { ok: true })
        return true
      }
      if (method === 'GET' && path === '/api/settings/blocks') { sendJson(res, 200, { blocks: nodeService.listBlocks().blocks ?? [] }); return true }
      if (method === 'POST' && path === '/api/settings/blocks') {
        const body = await readJsonBounded(req, MAX_JSON_BYTES)
        await audited('block.add', { kind: String(body.kind ?? ''), value: String(body.value ?? '') }, () => nodeService.addBlock({ kind: body.kind, value: body.value }))
        sendJson(res, 200, { ok: true })
        return true
      }
      if (method === 'POST' && path === '/api/settings/blocks/remove') {
        const body = await readJsonBounded(req, MAX_JSON_BYTES)
        await audited('block.remove', { kind: String(body.kind ?? ''), value: String(body.value ?? '') }, () => nodeService.removeBlock({ kind: body.kind, value: body.value }))
        sendJson(res, 200, { ok: true })
        return true
      }
      if (method === 'GET' && path === '/api/settings/audit') {
        const limitParam = url.searchParams.get('limit')
        const offsetParam = url.searchParams.get('offset')
        let limit = 50
        if (limitParam !== null) { limit = Number(limitParam); if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw fail('AUDIT_LIMIT_INVALID', 'limit 必须是 1-200 的整数。', 400) }
        let offset = 0
        if (offsetParam !== null) { offset = Number(offsetParam); if (!Number.isInteger(offset) || offset < 0) throw fail('AUDIT_OFFSET_INVALID', 'offset 必须是大于等于 0 的整数。', 400) }
        if (typeof auditLog?.readAudit !== 'function') throw fail('AUDIT_UNAVAILABLE', '审计服务暂不可用。', 503)
        const result = await auditLog.readAudit({ limit, offset })
        const records = Array.isArray(result) ? result : Array.isArray(result?.records) ? result.records : []
        sendJson(res, 200, { records })
        return true
      }
      throw fail('SETTINGS_ROUTE_NOT_FOUND', '未找到设置接口。', 404)
    } catch (error) {
      const mapped = failureOf(error)
      if (mapped.status >= 500) logger?.warn?.('[dsh-dev-worker-mesh] 设置请求异常：' + mapped.body.error.code + ' ' + mapped.body.error.message)
      if (res.headersSent) { res.end(); return true }
      sendJson(res, mapped.status, mapped.body)
      return true
    }
  }

  return { handle }
}
