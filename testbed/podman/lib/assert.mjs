export class CaseCheckError extends Error {
  constructor(check) {
    super(`检查失败：${check.name}${check.detail ? '：' + check.detail : ''}`)
    this.name = 'CaseCheckError'
    this.check = check
  }
}

export function createCheckCollector() {
  const checks = []
  return {
    checks,
    check(name, condition, detail = '') {
      const record = { name, ok: Boolean(condition), detail: String(detail ?? '').slice(0, 2000) }
      checks.push(record)
      if (!record.ok) throw new CaseCheckError(record)
      return record
    },
    record(name, condition, detail = '') {
      const record = { name, ok: Boolean(condition), detail: String(detail ?? '').slice(0, 2000) }
      checks.push(record)
      return record
    },
    summary() {
      return { total: checks.length, passed: checks.filter(item => item.ok).length, failed: checks.filter(item => !item.ok).length }
    },
  }
}
