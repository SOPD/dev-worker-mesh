import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const RUN_LABEL = 'io.dwm.lab.run'
const CASE_LABEL = 'io.dwm.lab.case'
const NODE_LABEL = 'io.dwm.lab.node'
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])

export function slug(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'x'
}

async function controlFetch(controlUrl, path, init = {}) {
  const response = await fetch(controlUrl + path, { ...init, signal: init.signal || AbortSignal.timeout(60000) })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || body.ok === false) {
    const error = body?.error || {}
    throw Object.assign(new Error(error.message || `控制面请求失败 HTTP ${response.status}`), {
      status: Number(error.status) || response.status,
      code: String(error.code || 'CONTROL_REQUEST_FAILED'),
    })
  }
  return body
}

function nodeRunArgs({ container, network, alias, volume, image, nodeSpec, runId, caseId, nodePort, controlPort }) {
  const args = [
    '-d', '--name', container, '--network', network, '--network-alias', `node-${alias}`,
    '--label', `${RUN_LABEL}=${runId}`, '--label', `${CASE_LABEL}=${caseId}`, '--label', `${NODE_LABEL}=${alias}`,
    '--volume', `${volume}:/data`,
    '--publish', `127.0.0.1::${nodePort}`, '--publish', `127.0.0.1::${controlPort}`,
    '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '128', '--memory', nodeSpec.memory || '256m',
    '--env', `LAB_ALIAS=${alias}`,
    '--env', `LAB_NODE_PORT=${nodePort}`, '--env', `LAB_CONTROL_PORT=${controlPort}`,
    '--env', `LAB_ACCEPT_WORKFLOWS=${(nodeSpec.acceptWorkflows || []).join(',')}`,
  ]
  if (nodeSpec.acceptDecisionMs !== undefined && nodeSpec.acceptDecisionMs !== null) args.push('--env', `LAB_ACCEPT_DECISION_MS=${nodeSpec.acceptDecisionMs}`)
  if (nodeSpec.stubWorkRunner) args.push('--env', 'LAB_STUB_WORK_RUNNER=1')
  if (nodeSpec.maxHops !== undefined) args.push('--env', `LAB_MAX_HOPS=${nodeSpec.maxHops}`)
  if (nodeSpec.offerTtlMs !== undefined) args.push('--env', `LAB_OFFER_TTL_MS=${nodeSpec.offerTtlMs}`)
  if (nodeSpec.taskDeadlineMs !== undefined) args.push('--env', `LAB_TASK_DEADLINE_MS=${nodeSpec.taskDeadlineMs}`)
  args.push(image)
  return args
}

export async function createLab(options) {
  const { podman, runId, caseId, imageTag, nodes: nodeSpecs = {}, links = [], redactor, logDir, verbose = false, log = () => {}, nodePort = 8657, controlPort = 8658 } = options
  const runSlug = slug(runId)
  const caseSlug = slug(caseId)
  const network = `dwm-${runSlug}-${caseSlug}`
  const aliases = Object.keys(nodeSpecs)
  const created = { containers: [], volumes: [], networks: [] }
  const nodes = {}

  const labels = { [RUN_LABEL]: runId, [CASE_LABEL]: caseId }
  async function rollbackCreated() {
    for (const container of [...created.containers].reverse()) {
      try { await podman.containerStop(container, 1) } catch { }
      try { await podman.containerRemove(container) } catch { }
    }
    for (const volume of created.volumes) {
      try { await podman.volumeRemove(volume) } catch { }
    }
    for (const networkName of created.networks) {
      try { await podman.networkRemove(networkName) } catch { }
    }
  }
  try {
  await podman.networkCreate(network, labels)
  created.networks.push(network)

  async function startNode(alias, nodeSpec) {
    const container = `${network}-${alias}`
    const volume = `${network}-${alias}`
    await podman.volumeCreate(volume, labels)
    created.volumes.push(volume)
    log(`[lab] 启动节点容器 ${container}`)
    created.containers.push(container)
    await podman.containerRun(nodeRunArgs({ container, network, alias, volume, image: imageTag, nodeSpec, runId, caseId, nodePort, controlPort }))
    const handle = {
      alias,
      container,
      network,
      volume,
      internalUrl: `http://node-${alias}:${nodePort}`,
      controlUrl: null,
      nodeUrl: null,
      nodeId: null,
      linkToken: null,
      async refreshPorts() {
        handle.controlUrl = await podman.port(container, controlPort)
        handle.nodeUrl = await podman.port(container, nodePort)
        if (!handle.controlUrl || !handle.nodeUrl) throw new Error(`节点 ${alias} 端口解析失败`)
      },
      async waitForHealth(timeoutMs = 90000) {
        const deadline = Date.now() + timeoutMs
        let lastError = null
        while (Date.now() < deadline) {
          const state = await podman.containerState(container).catch(() => null)
          if (state === 'exited') {
            const tail = await podman.logs(container).catch(() => '')
            throw new Error(`节点 ${alias} 容器退出：${String(tail).slice(-2000)}`)
          }
          try {
            await handle.refreshPorts()
            const health = await controlFetch(handle.controlUrl, '/lab/health', { signal: AbortSignal.timeout(3000) })
            if (health.ok) return true
          } catch (error) { lastError = error }
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        throw new Error(`节点 ${alias} 控制面就绪超时：${lastError?.message || lastError || '未知错误'}`)
      },
      async fetchIdentity() {
        const body = await controlFetch(handle.controlUrl, '/lab/identity')
        handle.nodeId = body.nodeId
        handle.linkToken = body.linkToken
        redactor?.add(body.linkToken)
        return body
      },
      async restart(timeoutMs = 90000) {
        log(`[lab] 重启节点容器 ${container}`)
        await podman.containerRestart(container)
        return handle.waitForHealth(timeoutMs)
      },
      async pause() { await podman.containerPause(container) },
      async unpause() { await podman.containerUnpause(container) },
      async disconnect() { await podman.networkDisconnect(network, container) },
      async reconnect({ withAlias = true } = {}) {
        await podman.networkConnect(network, container, withAlias ? { alias: `node-${alias}` } : {})
      },
      async collectLog(file) {
        const text = await podman.logs(container)
        await writeFile(file, redactor ? redactor.text(text) : text, 'utf8')
      },
      async remove() {
        await podman.containerStop(container, 3)
        await podman.containerRemove(container)
      },
    }
    await handle.refreshPorts()
    await handle.waitForHealth(verbose ? 120000 : 90000)
    await handle.fetchIdentity()
    log(`[lab] 节点 ${alias} 就绪：nodeId=${handle.nodeId.slice(0, 8)}… control=${handle.controlUrl} node=${handle.nodeUrl}`)
    return handle
  }

  for (const [alias, nodeSpec] of Object.entries(nodeSpecs)) {
    nodes[alias] = await startNode(alias, nodeSpec || {})
  }

  const lab = {
    runId, caseId, network, nodes, created,
    async link(aliasA, aliasB) {
      const a = nodes[aliasA], b = nodes[aliasB]
      await controlFetch(a.controlUrl, '/lab/peers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseUrl: b.internalUrl, linkToken: b.linkToken }) })
      await controlFetch(b.controlUrl, '/lab/peers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseUrl: a.internalUrl, linkToken: a.linkToken }) })
    },
    async expectControlError(alias, path, body) {
      try {
        await controlFetch(nodes[alias].controlUrl, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        return null
      } catch (error) {
        return { status: error.status, code: error.code, message: error.message }
      }
    },
    async createTask(alias, input) {
      const body = await controlFetch(nodes[alias].controlUrl, '/lab/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
      return body.task
    },
    async getTask(alias, taskId) {
      const body = await controlFetch(nodes[alias].controlUrl, `/lab/tasks/${taskId}`)
      return body.task
    },
    async getSnapshot(alias) {
      return controlFetch(nodes[alias].controlUrl, '/lab/snapshot')
    },
    async waitTask(alias, taskId, { timeoutMs = 30000, pollMs = 200 } = {}) {
      const deadline = Date.now() + timeoutMs
      let last = null
      while (Date.now() < deadline) {
        try { last = await lab.getTask(alias, taskId) } catch (error) { last = { pollError: String(error?.message || error) } }
        if (last && TERMINAL_STATUSES.has(last.status)) return last
        await new Promise(resolve => setTimeout(resolve, pollMs))
      }
      throw Object.assign(new Error(`等待任务 ${taskId} 超时（${timeoutMs}ms），最后状态：${JSON.stringify(last)}`), { code: 'WAIT_TIMEOUT', lastSnapshot: last })
    },
    async reconnectPeers(alias) {
      return controlFetch(nodes[alias].controlUrl, '/lab/peers/reconnect', { method: 'POST' })
    },
    async protocolFetch(alias, path, init = {}) {
      const node = nodes[alias]
      if (!node.nodeUrl) throw new Error(`节点 ${alias} 未解析节点端口`)
      return fetch(node.nodeUrl + path, { ...init, signal: init.signal || AbortSignal.timeout(30000) })
    },
    async downloadFile(alias, taskId, fileId, init = {}) {
      const response = await lab.protocolFetch(alias, `/tasks/${taskId}/files/${fileId}`, init)
      const buffer = Buffer.from(await response.arrayBuffer())
      return { status: response.status, headers: response.headers, buffer }
    },
    async cleanup(keepLab = false) {
      const info = { kept: Boolean(keepLab), logs: [], removed: { containers: [], volumes: [], networks: [] }, residuals: null }
      for (const alias of aliases) {
        const file = join(logDir, `${alias}.log`)
        try { await nodes[alias].collectLog(file); info.logs.push(file) } catch (error) { info.logs.push(`${alias}.log 收集失败：${error?.message || error}`) }
      }
      if (!keepLab) {
        for (const alias of aliases) {
          try { await nodes[alias].remove(); info.removed.containers.push(nodes[alias].container) } catch (error) { info.removed.containers.push(`${nodes[alias].container} 清理失败：${error?.message || error}`) }
        }
        for (const volume of created.volumes) {
          try { await podman.volumeRemove(volume); info.removed.volumes.push(volume) } catch (error) { info.removed.volumes.push(`${volume} 清理失败：${error?.message || error}`) }
        }
        try { await podman.networkRemove(network); info.removed.networks.push(network) } catch (error) { info.removed.networks.push(`${network} 清理失败：${error?.message || error}`) }
      }
      try {
        info.residuals = {
          containers: (await podman.containerList({ label: `${RUN_LABEL}=${runId}` })).filter(name => created.containers.includes(name)),
          networks: (await podman.networkList({ label: `${RUN_LABEL}=${runId}` })).filter(name => created.networks.includes(name)),
          volumes: (await podman.volumeList({ label: `${RUN_LABEL}=${runId}` })).filter(name => created.volumes.includes(name)),
        }
      } catch (error) { info.residuals = { error: String(error?.message || error) } }
      return info
    },
  }

  for (const [aliasA, aliasB] of links) {
    log(`[lab] 关联节点 ${aliasA} <-> ${aliasB}`)
    await lab.link(aliasA, aliasB)
  }
  return lab
  } catch (error) {
    await rollbackCreated()
    throw error
  }
}
