import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export const DWM_WORKSPACE_TITLE = 'DWMWorkspace'

export function dwmWorkspaceDir(dshHome) {
  return join(String(dshHome || ''), 'dsh-dev-worker-mesh', 'workspace')
}

function withTimeout(promise, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('等待 workspaceRegistry 超时')), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export function createDwmWorkspaceManager(ctx, { logger, dshHome, attachTimeoutMs = 10000, mkdirImpl = mkdir } = {}) {
  const warn = message => {
    try { logger?.warn?.(message) } catch {}
  }
  const resolveRegistry = () => {
    try { return ctx?.get?.('workspaceRegistry') } catch { return undefined }
  }
  const canAwaitRegistry = typeof ctx?.inject === 'function'
  let pendingEnsure = null
  const pendingSessions = new Set()
  const attachedSessions = new Set()

  function attachToWorkspace(workspace, sessionId) {
    if (attachedSessions.has(sessionId)) return Promise.resolve()
    attachedSessions.add(sessionId)
    if (typeof workspace?.attachSession !== 'function') {
      warn('[dwm-workspace] 工作区实例未提供 attachSession，跳过会话归组。')
      return Promise.resolve()
    }
    return withTimeout(workspace.attachSession(sessionId), attachTimeoutMs).catch(error => {
      warn(`[dwm-workspace] 会话 ${sessionId} 归组到 DWMWorkspace 失败：${error?.message || error}`)
    })
  }

  async function attachPending() {
    if (pendingSessions.size === 0) return
    const workspace = await ensure()
    if (!workspace) return
    for (const sessionId of [...pendingSessions]) {
      pendingSessions.delete(sessionId)
      await attachToWorkspace(workspace, sessionId)
    }
  }

  async function ensureWorkspace(registry, dir) {
    const matches = typeof registry.findByMainDirectory === 'function'
      ? await registry.findByMainDirectory(dir)
      : []
    const owned = matches.filter(workspace => workspace?.title === DWM_WORKSPACE_TITLE)
    const workspace = owned.find(entry => Array.isArray(entry.sessionIds) && entry.sessionIds.length > 0)
      ?? owned[0]
      ?? matches[0]
      ?? await registry.create(dir, DWM_WORKSPACE_TITLE)
    for (const duplicate of owned) {
      if (duplicate.id === workspace.id) continue
      if (Array.isArray(duplicate.sessionIds) && duplicate.sessionIds.length > 0) continue
      if (typeof registry.delete !== 'function') continue
      try {
        await registry.delete(duplicate.id)
      } catch (error) {
        warn(`[dwm-workspace] 清理重复的 DWMWorkspace 失败：${error?.message || error}`)
      }
    }
    return workspace
  }

  async function ensure() {
    if (pendingEnsure) return pendingEnsure
    pendingEnsure = (async () => {
      const registry = resolveRegistry()
      if (typeof registry?.create !== 'function') {
        if (!canAwaitRegistry) {
          warn('[dwm-workspace] 当前运行时没有 workspaceRegistry，跳过 DWMWorkspace 工作区创建。')
        }
        return undefined
      }
      const dir = dwmWorkspaceDir(dshHome)
      try {
        await mkdirImpl(dir, { recursive: true })
      } catch (error) {
        warn(`[dwm-workspace] 创建 DWMWorkspace 目录失败：${error?.message || error}`)
        return undefined
      }
      try {
        return await ensureWorkspace(registry, dir)
      } catch (error) {
        warn(`[dwm-workspace] 注册 DWMWorkspace 工作区失败：${error?.message || error}`)
        return undefined
      }
    })().finally(() => { pendingEnsure = null })
    return pendingEnsure
  }

  async function attach(sessionId) {
    if (!sessionId || attachedSessions.has(sessionId) || pendingSessions.has(sessionId)) return
    const workspace = await ensure()
    if (!workspace) {
      if (canAwaitRegistry && typeof resolveRegistry()?.create !== 'function') pendingSessions.add(sessionId)
      return
    }
    await attachToWorkspace(workspace, sessionId)
  }

  if (canAwaitRegistry) {
    ctx.inject(['workspaceRegistry'], () => {
      void (async () => {
        await ensure()
        await attachPending()
      })().catch(error => warn(`[dwm-workspace] 等待 workspaceRegistry 就绪后创建 DWMWorkspace 失败：${error?.message || error}`))
    })
  }

  return { ensure, attach, title: DWM_WORKSPACE_TITLE, dir: () => dwmWorkspaceDir(dshHome) }
}
