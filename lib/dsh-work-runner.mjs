import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

function workError(code, message) {
  return Object.assign(new Error(message), { code })
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
}

export function sanitizeWorkSummary(input, { workspaceDir = '', deliverablesDir = '', cwd = '' } = {}) {
  let output = String(input ?? '')
  const replacements = [
    [workspaceDir, '工作区'],
    [cwd, '工作区'],
    [deliverablesDir, 'deliverables'],
  ]
  for (const [root, label] of replacements) {
    if (!root) continue
    let variants = [root, root.replace(/\\/g, '/'), pathToFileURL(root).href]
    for (const variant of new Set(variants)) output = output.split(variant).join(label)
  }
  return output
}

export function cannotHandleReason(input) {
  const firstLine = String(input ?? '').split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''
  const normalized = firstLine.replace(/^[>#*_`\s-]+/, '')
  const match = /^CANNOT_COMPLETE(?:[\s:：-]+(.*)|$)/i.exec(normalized)
  if (!match) return null
  return String(match[1] || '').replace(/^[*_`\s]+|[*_`\s]+$/g, '').slice(0, 2000) || '当前节点无法完成该任务。'
}

async function collectDeliverables(deliverablesDir) {
  const files = []
  async function walk(dir, depth) {
    if (depth > 5 || files.length >= 20) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) { if (error?.code === 'ENOENT') return; throw error }
    for (const entry of entries) {
      if (files.length >= 20) break
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) { await walk(path, depth + 1); continue }
      if (!entry.isFile()) continue
      const name = relative(deliverablesDir, path).split('\\').join('/')
      files.push({ path, name, mediaType: '' })
    }
  }
  await walk(deliverablesDir, 0)
  return files
}

function buildPrompt(work) {
  const lines = [
    '你是 dev-worker-mesh 的一个执行节点 worker。请在当前机器上直接完成下面这个已授权的任务。',
    '',
    '任务标题：' + String(work.title || ''),
    '任务描述：' + String(work.description || ''),
    '当前节点系统：' + process.platform + ' / ' + process.arch,
    '工作目录：' + work.workspaceDir,
    '最终交付物目录：' + work.deliverablesDir,
  ]
  const resources = Array.isArray(work.resources) ? work.resources : []
  if (resources.length) {
    lines.push('', '任务可用的代码仓库：')
    for (const resource of resources) {
      if (!resource) continue
      lines.push('- ' + String(resource.name || '未命名仓库') + ' [' + String(resource.kind || 'git') + '] ' + String(resource.locator || ''))
    }
  } else {
    lines.push('', '没有提供可用的代码仓库配置；如果任务需要访问仓库但描述中也没有可用的访问信息，请按下面的 CANNOT_COMPLETE 约定返回。')
  }
  lines.push(
    '',
    '执行要求：',
    '- 直接使用可用的工具开始执行，不要进入 plan mode，不要向用户提问或等待确认，不要只给方案。',
    '- 请把源代码、构建中间产物等放在工作目录内。',
    '- 将最终需要回传的文件（压缩包、报告等）保存到“最终交付物目录”。最多回传该目录内 20 个文件；不要把源代码、node_modules 或中间产物放进去。',
    '- 本任务只做本机工作区内的本地操作：可以修改并在本地提交 commit，但不要 push 到远端、创建 MR、合并或部署，也不要修改节点配置或全局系统设置。',
    '- 如果当前机器的系统、架构、工具链或可访问资源无法完成该任务（例如任务明确要求 Linux 而当前节点不是 Linux，或必需仓库不可达），不要勉强产出部分结果：最终回答的第一行写 `CANNOT_COMPLETE: 原因`。源节点会尝试转发给其他节点。',
    '- 如果缺少访问仓库的凭据，请说明缺少什么，不要编造结果。不要把任何 token、密码或凭据写进回复或交付物。',
    '- 完成后用中文给出简短总结：做了什么、关键命令与结果、交付物文件名。',
    '',
    '请现在开始执行。',
  )
  return lines.join('\n')
}

export function createDshWorkRunner(ctx, { logger, resolveModel, maxPromptChars = 30000, workspaceGroup } = {}) {
  return async function runDshWork(work = {}) {
    const agents = ctx.get('agents')
    const presets = ctx.get('agentPresets')
    if (!agents?.create || !presets?.mount) throw workError('WORK_RUNNER_UNAVAILABLE', '当前节点缺少 DSH Agent 执行器或 standard preset。')

    let selection
    try { selection = typeof resolveModel === 'function' ? resolveModel() : ctx.get('agentDefaultModel')?.currentSelection?.() } catch (error) { throw workError('WORK_MODEL_UNAVAILABLE', '无法解析执行所用模型：' + (error?.message || error)) }
    if (!selection?.provider || !selection?.model) {
      try { selection = ctx.get('agentDefaultModel')?.currentSelection?.() } catch {}
    }
    if (!selection?.provider || !selection?.model) throw workError('WORK_MODEL_UNAVAILABLE', '没有可用的模型配置，无法启动执行节点 worker。')
    const agentOptions = { provider: selection.provider, model: selection.model }
    if (selection.reasoningEffort) agentOptions.reasoningEffort = selection.reasoningEffort

    const workspaceDir = String(work.workspaceDir || '')
    const deliverablesDir = String(work.deliverablesDir || '')
    if (!workspaceDir || !deliverablesDir) throw workError('WORK_INPUT_INVALID', '缺少工作目录或交付物目录。')
    let cwd = workspaceDir
    try {
      const fs = ctx.get('fs')
      if (fs?.resolve && fs?.processPath) cwd = fs.processPath(await fs.resolve(workspaceDir))
    } catch {}

    const preset = await presets.resolve('standard')
    const presetId = preset.id
    const sessionId = 'session-' + randomUUID()
    let handle
    let stopEvents = () => {}
    let stopAgentErrors = () => {}
    let timeoutTimer
    try {
      handle = await agents.create({
        sessionId,
        agentOptions,
        meta: { cwd, agentPreset: presetId },
        setup: async (agentCtx, agent) => {
          await presets.mount(agentCtx, presetId)
          const wd = agentCtx.get('workingDirectory')
          if (wd?.set) await wd.set(agent, cwd)
        },
      })
      const agent = handle.agent
      if (workspaceGroup?.attach) {
        try { await workspaceGroup.attach(sessionId) } catch (error) { logger?.warn?.('[work-runner] 任务会话归组到 DWMWorkspace 失败：' + (error?.message || error)) }
      }
      try {
        const permissions = ctx.get('permissionPresets')
        if (permissions) { permissions.resolve('danger-full-access'); permissions.set(agent.session, 'danger-full-access') }
      } catch (error) { logger?.warn?.('[work-runner] 设置执行权限失败：' + (error?.message || error)) }

      const firstSeq = agent.session.seq
      const outcome = { started: false, text: '', reason: undefined }
      let agentError = null
      stopEvents = ctx.on('session/event', (session, event) => {
        if (session !== agent.session || event.seq < firstSeq) return
        if (event.type === 'turn/start') { outcome.started = true; outcome.reason = undefined; return }
        if (!outcome.started) return
        if (event.type === 'assistant/message') {
          const joined = extractText(event.data?.message?.content || '')
          if (joined) outcome.text = joined
        }
        if (event.type === 'turn/end') outcome.reason = event.data?.reason
      })
      try {
        stopAgentErrors = ctx.on('agent/error', payload => { if (payload?.agent === agent) agentError = payload.error })
      } catch {}

      const prompt = buildPrompt({ ...work, workspaceDir, deliverablesDir })
      const deadlineMs = Date.parse(String(work.deadlineAt || ''))
      const budget = Number.isFinite(deadlineMs) ? deadlineMs - Date.now() - 500 : 120000
      if (budget <= 0) throw workError('WORK_TIMEOUT', '任务剩余时间不足，未开始执行。')
      const timeoutMs = Math.max(1000, budget)
      const timeout = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => {
          try { agent.cancel({ kind: 'user' }) } catch {}
          reject(workError('WORK_TIMEOUT', '任务执行超过截止时间，已取消。'))
        }, timeoutMs)
        timeoutTimer.unref?.()
      })
      const subagents = ctx.get('subagents')
      const drive = (async () => {
        agent.followup({ content: [{ type: 'text', text: prompt.slice(0, maxPromptChars) }], source: { kind: 'user' } })
        while (true) {
          await agent.whenIdle()
          const idleSeq = agent.session.seq
          if (!await subagents?.waitForTreeWork(agent) && agent.status === 'idle' && agent.session.seq === idleSeq) break
        }
      })()
      await Promise.race([drive, timeout])
      clearTimeout(timeoutTimer); timeoutTimer = undefined
      try { await ctx.get('sessions')?.flush?.(agent.session) } catch {}

      const reason = outcome.reason
      if (reason?.kind !== 'completed') {
        if (reason?.kind === 'error') throw workError('WORK_EXECUTION_FAILED', '执行节点 worker 失败：' + (reason.error?.code || 'ERROR') + ' ' + (reason.error?.message || ''))
        if (agentError) throw workError('WORK_EXECUTION_FAILED', '执行节点 worker 失败：' + (agentError.code || 'ERROR') + ' ' + (agentError.message || ''))
        throw workError('WORK_INCOMPLETE', '执行节点 worker 未正常完成（' + String(reason?.kind || 'unknown') + '）。')
      }
      const text = String(outcome.text || '').trim()
      const cannot = cannotHandleReason(text)
      if (cannot !== null) throw workError('WORK_CANNOT_HANDLE', cannot)
      const artifacts = await collectDeliverables(deliverablesDir)
      return { summary: sanitizeWorkSummary(text, { workspaceDir, deliverablesDir, cwd }) || '任务已完成。', artifacts }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      try { stopEvents() } catch {}
      try { stopAgentErrors() } catch {}
      try { await handle?.dispose?.() } catch (error) { logger?.warn?.('[work-runner] 释放执行 Agent 失败：' + (error?.message || error)) }
    }
  }
}

export { buildPrompt as buildWorkPrompt, extractText as extractWorkText }
