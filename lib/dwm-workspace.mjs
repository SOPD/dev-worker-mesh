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
    try { return ctx?.get?.('workspaceRegistry', false) } catch { return undefined }
  }
  let pendingEnsure = null
  const processedSessions = new Set()

  async function ensure() {
    if (pendingEnsure) return pendingEnsure
    pendingEnsure = (async () => {
      const registry = resolveRegistry()
      if (typeof registry?.create !== 'function') {
        warn('[dwm-workspace] 当前运行时没有 workspaceRegistry，跳过 DWMWorkspace 工作区创建。')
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
        return await registry.create(dir, DWM_WORKSPACE_TITLE)
      } catch (error) {
        warn(`[dwm-workspace] 注册 DWMWorkspace 工作区失败：${error?.message || error}`)
        return undefined
      }
    })().finally(() => { pendingEnsure = null })
    return pendingEnsure
  }

  async function attach(sessionId) {
    if (!sessionId || processedSessions.has(sessionId)) return
    processedSessions.add(sessionId)
    const workspace = await ensure()
    if (!workspace) return
    if (typeof workspace.attachSession !== 'function') {
      warn('[dwm-workspace] 工作区实例未提供 attachSession，跳过会话归组。')
      return
    }
    try {
      await withTimeout(workspace.attachSession(sessionId), attachTimeoutMs)
    } catch (error) {
      warn(`[dwm-workspace] 会话 ${sessionId} 归组到 DWMWorkspace 失败：${error?.message || error}`)
    }
  }

  return { ensure, attach, title: DWM_WORKSPACE_TITLE, dir: () => dwmWorkspaceDir(dshHome) }
}
