import { spawn } from 'node:child_process'

export class PodmanError extends Error {
  constructor(message, { args, exitCode, stdout, stderr } = {}) {
    super(message)
    this.name = 'PodmanError'
    this.args = args
    this.exitCode = exitCode
    this.stdout = stdout
    this.stderr = stderr
  }
}

export { runProcess }
function runProcess(command, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolveProcess, rejectProcess) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      rejectProcess(new PodmanError(`命令超时 ${timeoutMs}ms：${command} ${args.join(' ')}`, { args, exitCode: null, stdout, stderr }))
    }, timeoutMs)
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', error => {
      if (settled) return
      settled = true; clearTimeout(timer)
      rejectProcess(new PodmanError(`无法执行 ${command}：${error.message}`, { args, exitCode: null, stdout, stderr }))
    })
    child.on('close', code => {
      if (settled) return
      settled = true; clearTimeout(timer)
      resolveProcess({ exitCode: code ?? 1, stdout, stderr })
    })
  })
}

export function createPodman({ command = 'podman', verbose = false, onCommand } = {}) {
  async function run(args, { timeoutMs = 120000, allowFail = false } = {}) {
    if (verbose || onCommand) onCommand?.(args)
    const result = await runProcess(command, args, { timeoutMs })
    if (result.exitCode !== 0 && !allowFail) {
      throw new PodmanError(`podman ${args.join(' ')} 失败（exit ${result.exitCode}）`, { args, ...result })
    }
    return result
  }

  function parseLines(text) {
    return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  }

  return {
    run,
    async version() {
      const result = await run(['version', '--format', '{{.Client.Version}} {{.Server.Version}}'], { timeoutMs: 30000 })
      const [client, server] = result.stdout.trim().split(/\s+/)
      return { client, server }
    },
    async imageExists(name) {
      const result = await run(['image', 'exists', name], { allowFail: true, timeoutMs: 30000 })
      return result.exitCode === 0
    },
    async imageInspectId(name) {
      const result = await run(['image', 'inspect', '--format', '{{.Id}}', name], { timeoutMs: 30000 })
      return result.stdout.trim()
    },
    async build({ tag, nodeImage, contextDir, containerfile, timeoutMs = 600000 }) {
      const args = ['build']
      if (containerfile) args.push('-f', containerfile)
      args.push('-t', tag, '--build-arg', `NODE_IMAGE=${nodeImage}`, contextDir)
      return run(args, { timeoutMs })
    },
    async networkCreate(name, labels = {}) {
      const args = ['network', 'create']
      for (const [key, value] of Object.entries(labels)) args.push('--label', `${key}=${value}`)
      args.push(name)
      return run(args, { timeoutMs: 60000 })
    },
    async networkRemove(name) {
      return run(['network', 'rm', name], { allowFail: true, timeoutMs: 60000 })
    },
    async networkList({ label } = {}) {
      const args = ['network', 'ls', '--format', '{{.Name}}']
      if (label) args.push('--filter', `label=${label}`)
      const result = await run(args, { timeoutMs: 30000 })
      return parseLines(result.stdout)
    },
    async networkDisconnect(network, container) {
      return run(['network', 'disconnect', network, container], { timeoutMs: 60000 })
    },
    async networkConnect(network, container, { alias } = {}) {
      const args = ['network', 'connect']
      if (alias) args.push('--alias', alias)
      args.push(network, container)
      return run(args, { timeoutMs: 60000 })
    },
    async containerRun(args) {
      return run(['container', 'run', ...args], { timeoutMs: 180000 })
    },
    async containerStop(name, timeoutSeconds = 5) {
      return run(['container', 'stop', '-t', String(timeoutSeconds), name], { allowFail: true, timeoutMs: 60000 })
    },
    async containerRemove(name) {
      return run(['container', 'rm', '-f', name], { allowFail: true, timeoutMs: 60000 })
    },
    async containerRestart(name, timeoutSeconds = 10) {
      return run(['container', 'restart', '-t', String(timeoutSeconds), name], { timeoutMs: 120000 })
    },
    async containerPause(name) {
      return run(['container', 'pause', name], { timeoutMs: 60000 })
    },
    async containerUnpause(name) {
      return run(['container', 'unpause', name], { timeoutMs: 60000 })
    },
    async containerState(name) {
      const result = await run(['container', 'inspect', '--format', '{{.State.Status}}', name], { allowFail: true, timeoutMs: 30000 })
      return result.exitCode === 0 ? result.stdout.trim() : null
    },
    async port(name, containerPort) {
      const result = await run(['port', name, `${containerPort}/tcp`], { allowFail: true, timeoutMs: 30000 })
      if (result.exitCode !== 0) return null
      const match = /:(\d+)\s*$/.exec(result.stdout.trim())
      if (!match) return null
      return `http://127.0.0.1:${match[1]}`
    },
    async logs(name) {
      const result = await run(['logs', name], { allowFail: true, timeoutMs: 60000 })
      return `${result.stdout}${result.stderr}`
    },
    async containerList({ label } = {}) {
      const args = ['ps', '-a', '--format', '{{.Names}}']
      if (label) args.push('--filter', `label=${label}`)
      const result = await run(args, { timeoutMs: 30000 })
      return parseLines(result.stdout)
    },
    async volumeCreate(name, labels = {}) {
      const args = ['volume', 'create']
      for (const [key, value] of Object.entries(labels)) args.push('--label', `${key}=${value}`)
      args.push(name)
      return run(args, { timeoutMs: 30000 })
    },
    async volumeRemove(name) {
      return run(['volume', 'rm', name], { allowFail: true, timeoutMs: 30000 })
    },
    async volumeList({ label } = {}) {
      const args = ['volume', 'ls', '--format', '{{.Name}}']
      if (label) args.push('--filter', `label=${label}`)
      const result = await run(args, { allowFail: true, timeoutMs: 30000 })
      if (result.exitCode !== 0) return []
      return parseLines(result.stdout)
    },
  }
}
