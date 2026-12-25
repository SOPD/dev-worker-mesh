const LONG_SECRET_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi

export function createRedactor() {
  const secrets = new Set()
  return {
    add(value) {
      if (typeof value === 'string' && value.length >= 8) secrets.add(value)
    },
    has(value) {
      for (const secret of secrets) if (typeof value === 'string' && value.includes(secret)) return true
      return false
    },
    text(value) {
      let out = String(value ?? '')
      for (const secret of secrets) out = out.split(secret).join('[REDACTED]')
      out = out.replace(BEARER_RE, '$1[REDACTED]')
      out = out.replace(LONG_SECRET_RE, '[REDACTED]')
      return out
    },
    json(value) {
      return this.text(JSON.stringify(value))
    },
    list() { return [...secrets] },
  }
}
