import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { nowIso, redactText } from './util.mjs'

const SENSITIVE_KEY = /(token|secret|password|passphrase|credential|cookie|authorization)/i

function shortError(error) {
  return String(error?.message || error || '未知错误').slice(0, 500)
}

function redactAudit(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') {
    if (typeof value === 'string') return redactText(value).slice(0, 200)
    return value ?? null
  }
  if (Array.isArray(value)) return value.slice(0, 20).map(item => redactAudit(item, depth + 1))
  const out = {}
  for (const [key, item] of Object.entries(value).slice(0, 24)) {
    out[key] = SENSITIVE_KEY.test(key) ? '***' : redactAudit(item, depth + 1)
  }
  return out
}

export class NodeAuditLog {
  constructor({ rootDir, logger = console, now = nowIso } = {}) {
    if (!rootDir) throw new Error('NodeAuditLog 需要 rootDir')
    this.auditFile = join(rootDir, 'audit.jsonl')
    this.logger = logger
    this.now = now
    this.chain = Promise.resolve()
  }

  async init() {
    await mkdir(dirname(this.auditFile), { recursive: true })
  }

  audit(actor, action, { params } = {}) {
    const record = {
      at: this.now(),
      via: actor?.via === 'web' || actor?.via === 'dsh-tab' || actor?.via === 'agent' ? actor.via : 'system',
      principal: String(actor?.principal || 'node-operator').slice(0, 120),
      action: String(action).slice(0, 120),
      ...(params ? { params: redactAudit(params) } : {}),
    }
    this.chain = this.chain
      .then(() => appendFile(this.auditFile, JSON.stringify(record) + '\n', 'utf8'))
      .catch(error => this.logger?.warn?.('[dsh-dev-worker-mesh] 审计写入失败：' + shortError(error)))
  }

  async drain() {
    await this.chain
  }

  async readAudit({ limit = 100, offset = 0 } = {}) {
    const numericLimit = Number(limit)
    const numericOffset = Number(offset)
    const size = Number.isFinite(numericLimit) && numericLimit >= 1 ? Math.min(200, Math.trunc(numericLimit)) : 100
    const from = Number.isFinite(numericOffset) ? Math.max(0, Math.trunc(numericOffset)) : 0
    let raw
    try { raw = await readFile(this.auditFile, 'utf8') }
    catch (error) { if (error?.code === 'ENOENT') return []; throw error }
    const records = []
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try { const parsed = JSON.parse(trimmed); if (parsed && typeof parsed === 'object') records.push(parsed) } catch {}
    }
    return records.slice().reverse().slice(from, from + size)
  }
}
