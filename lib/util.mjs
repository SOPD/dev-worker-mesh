import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve, relative, isAbsolute } from 'node:path'

export const PLUGIN_VERSION = '0.1.0'

export function nowIso() {
  return new Date().toISOString()
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}

export function configHash(value) {
  return sha256(stableStringify(value))
}

export function makeId(prefix = '') {
  return `${prefix}${randomUUID()}`
}

export function safeName(value, max = 48) {
  const s = String(value ?? '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return (s || 'item').slice(0, max)
}

export function shortHash(value) {
  return sha256(stableStringify(value)).slice(0, 12)
}

export function assertInside(root, target) {
  const r = resolve(root)
  const t = resolve(target)
  const rel = relative(r, t)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return t
  throw new Error(`路径越界：${target}`)
}

export function redactText(input, secrets = []) {
  let text = String(input ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) text = text.split(secret).join('***')
  }
  return text
    .replace(/\bglpat-[A-Za-z0-9_-]{8,}\b/g, '***')
    .replace(/(PRIVATE-TOKEN\s*[:=]\s*)\S+/gi, '$1***')
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/((?:password|passwd|pwd|token|secret)\s*[:=]\s*)[^\s,;]+/gi, '$1***')
}

export function tailText(text, limit = 12000) {
  const s = String(text ?? '')
  return s.length <= limit ? s : `…（前 ${s.length - limit} 字符已截断）\n${s.slice(-limit)}`
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    throw error
  }
}

export async function writeJsonAtomic(file, data) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

export function sleep(ms, signal) {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal?.aborted) return rejectSleep(signal.reason ?? new Error('Aborted'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolveSleep()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      rejectSleep(signal.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function killTree(child) {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  } catch {
    // 已退出
  }
}

/**
 * 运行受控命令。环境由调用方明确给出，输出只保留尾部并有上限。
 */
export function runCommand(command, options = {}) {
  const {
    cwd,
    env = process.env,
    timeoutMs = 30 * 60 * 1000,
    signal,
    shell = true,
    maxOutputBytes = 256 * 1024,
  } = options
  const startedAt = Date.now()
  return new Promise(resolveRun => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let outputBytes = 0
    const append = (chunk, which) => {
      const text = chunk.toString('utf8')
      outputBytes += chunk.length
      if (which === 'stdout') stdout += text
      else stderr += text
      while (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > maxOutputBytes) {
        if (stdout.length > stderr.length) stdout = stdout.slice(Math.max(1, Math.floor(stdout.length / 4)))
        else stderr = stderr.slice(Math.max(1, Math.floor(stderr.length / 4)))
      }
    }
    let child
    try {
      child = spawn(command, {
        cwd,
        env,
        shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolveRun({ ok: false, exitCode: null, output: String(error?.message ?? error), stdout: '', stderr: String(error?.message ?? error), durationMs: Date.now() - startedAt, timedOut: false, aborted: false })
      return
    }
    const finish = (exitCode, extra = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      const output = [stdout, stderr, extra].filter(Boolean).join(stdout && stderr ? '\n' : '').trim()
      resolveRun({
        ok: exitCode === 0 && !timedOut && !aborted,
        exitCode: timedOut ? 124 : aborted ? 130 : exitCode,
        output,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        timedOut,
        aborted,
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      finish(124, `\n[命令超时 ${timeoutMs}ms]`)
    }, timeoutMs)
    const onAbort = () => {
      aborted = true
      killTree(child)
      finish(130, '\n[命令已取消]')
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', chunk => append(chunk, 'stdout'))
    child.stderr?.on('data', chunk => append(chunk, 'stderr'))
    child.on('error', error => finish(1, String(error?.message ?? error)))
    child.on('close', code => finish(code ?? 1))
  })
}

export function cleanEnv(base = process.env) {
  const env = { ...base }
  for (const key of Object.keys(env)) {
    if (/(TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|SSH_AUTH_SOCK)/i.test(key)) delete env[key]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  env.GCM_INTERACTIVE = 'never'
  return env
}

export function asArray(value) {
  if (Array.isArray(value)) return value
  if (value === undefined || value === null || value === '') return []
  return [value]
}

export function formatDuration(ms) {
  if (ms === undefined || ms === null) return ''
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`
}
