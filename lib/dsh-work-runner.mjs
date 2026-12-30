import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildMeshBriefing } from './mesh-briefing.mjs'

function workError(code, message) {
  return Object.assign(new Error(message), { code })
}

function workTimeout() {
  return workError('WORK_TIMEOUT', '任务执行超过截止时间，已取消。')
}

async function disposeWorkHandle(env, handle) {
  try { await handle?.dispose?.() } catch (error) { env.logger?.warn?.('[work-runner] 释放执行 Agent 失败：' + (error?.message || error)) }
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

const TASK_TITLE_LIMIT = 200
const PROMPT_TAIL_ANCHOR = '\n\n执行要求：'
const PROMPT_TRUNCATION_MARKER = '\n…（提示内容过长，已截断）'

function taskText(value, max) {
  const text = String(value ?? '')
  return text.length <= max ? text : text.slice(0, max) + '…（内容过长，已截断）'
}

function fitPrompt(prompt, maxPromptChars) {
  const text = String(prompt ?? '')
  if (text.length <= maxPromptChars) return text
  const anchorIndex = text.lastIndexOf(PROMPT_TAIL_ANCHOR)
  const tail = anchorIndex >= 0 ? text.slice(anchorIndex) : ''
  const headBudget = maxPromptChars - tail.length - PROMPT_TRUNCATION_MARKER.length
  if (anchorIndex < 0 || headBudget <= 0) return text.slice(0, maxPromptChars)
  return text.slice(0, anchorIndex).slice(0, headBudget) + PROMPT_TRUNCATION_MARKER + tail
}

function inputManifestLines(inputs) {
  const list = (Array.isArray(inputs) ? inputs : []).filter(item => item && typeof item === 'object' && !Array.isArray(item))
  if (!list.length) return []
  const lines = ['', '任务输入文件（节点已把文件下载到以下路径，内容不在本提示中，请按需用工具读取）：']
  for (const item of list) {
    const size = Number.isFinite(Number(item.size)) ? Number(item.size) + ' 字节' : '大小未知'
    lines.push('- ' + String(item.name || 'file') + ' [' + String(item.mediaType || 'application/octet-stream') + ']（' + size + '）：' + String(item.path || ''))
  }
  return lines
}

function buildPrompt(work, { localContext } = {}) {
  const lines = [
    '你是 dev-worker-mesh 的一个执行节点 worker。请在当前机器上直接完成下面这个已授权的任务。',
    '',
    buildMeshBriefing(localContext, {
      workflowMatched: work.workflowMatched,
      matchedWorkflowId: work.matchedWorkflowId,
      matchedWorkflowName: work.matchedWorkflowName,
      schedulingGuidance: work.schedulingGuidance,
    }),
    '',
    '任务标题：' + taskText(work.title, TASK_TITLE_LIMIT),
    '任务描述：' + String(work.description || ''),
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
    lines.push('', '没有提供可用的代码仓库配置；如果任务需要访问仓库但描述中也没有可用的访问信息，请按简报中的 CANNOT_COMPLETE 约定返回。')
  }
  lines.push(...inputManifestLines(work.inputs))
  lines.push(
    '',
    '执行要求：',
    '- 直接使用可用的工具开始执行，不要进入 plan mode，不要向用户提问或等待确认，不要只给方案。',
    '- 请把源代码、构建中间产物等放在工作目录内。',
    '- 将最终需要提交的结果文件（压缩包、报告等）保存到“最终交付物目录”；节点程序会把它们提交到任务源节点该任务的任务文件夹。最多提交该目录内 20 个文件；不要把源代码、node_modules 或中间产物放进去。',
    '- 本任务只做本机工作区内的本地操作：可以修改并在本地提交 commit，但不要 push 到远端、创建 MR、合并或部署，也不要修改节点配置或全局系统设置。',
    '- 如果缺少访问仓库的凭据，请说明缺少什么，不要编造结果。不要把任何 token、密码或凭据写进回复或交付物。',
    '- 完成后用中文给出简短总结：做了什么、关键命令与结果、交付物文件名。',
    '',
    '请现在开始执行。',
  )
  return lines.join('\n')
}

export const FLOW_TOOL_NAME = 'dev_worker_workflow_next'

function readFlowOutcomes(node) {
  return Array.isArray(node?.outcomes) ? node.outcomes.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : []
}

export function buildFlowNodePrompt(node, { work = {}, isFirst = false, triggerLabel = '', resources = [], localContext } = {}) {
  const outcomes = readFlowOutcomes(node)
  const lines = [
    '你是 dev-worker-mesh 的执行节点 worker，正在执行一个多节点工作流中的单个节点。',
    '',
    buildMeshBriefing(localContext, {
      workflowMatched: work.workflowMatched,
      matchedWorkflowId: work.matchedWorkflowId,
      matchedWorkflowName: work.matchedWorkflowName,
      schedulingGuidance: work.schedulingGuidance,
    }),
    '',
    '节点名称：' + String(node?.name || ''),
    '节点任务：' + String(node?.task || ''),
  ]
  if (isFirst) lines.push('任务描述：' + String(work.description || ''))
  else lines.push('本节点由上一节点的结论「' + String(triggerLabel || '') + '」触发，请完成本节点任务。')
  lines.push(
    '工作目录：' + work.workspaceDir,
    '最终交付物目录：' + work.deliverablesDir,
  )
  const resourceList = Array.isArray(resources) ? resources : []
  if (resourceList.length) {
    lines.push('', '任务可用的代码仓库：')
    for (const resource of resourceList) {
      if (!resource) continue
      lines.push('- ' + String(resource.name || '未命名仓库') + ' [' + String(resource.kind || 'git') + '] ' + String(resource.locator || ''))
    }
  } else {
    lines.push('', '没有提供可用的代码仓库配置；如果任务需要访问仓库但拿不到访问信息，请如实说明，不要编造结果。')
  }
  lines.push(...inputManifestLines(work.inputs))
  lines.push(
    '',
    '执行要求：',
    '- 直接使用可用的工具开始执行，不要进入 plan mode，不要向用户提问或等待确认，不要只给方案。',
    '- 请把源代码、构建中间产物等放在工作目录内。',
    '- 将最终需要提交的结果文件（压缩包、报告等）保存到“最终交付物目录”；节点程序会把它们提交到任务源节点该任务的任务文件夹。最多提交该目录内 20 个文件；不要把源代码、node_modules 或中间产物放进去。',
    '- 本任务只做本机工作区内的本地操作：可以修改并在本地提交 commit，但不要 push 到远端、创建 MR、合并或部署，也不要修改节点配置或全局系统设置。',
    '- 如果缺少访问仓库的凭据，请说明缺少什么，不要编造结果。不要把任何 token、密码或凭据写进回复或交付物。',
  )
  if (outcomes.length) {
    lines.push('- 当前节点有以下结论，完成本节点后调用工具 ' + FLOW_TOOL_NAME + ' 提交选择，conclusion 参数填写其中一个结论名称：')
    for (const outcome of outcomes) lines.push('  - ' + String(outcome.label || ''))
    lines.push('- 只有第一次有效选择生效，之后的调用不会改变它；无效的结论名称不会推进工作流，可以重新选择。')
    lines.push('- 业务上的失败也是正常结论：按实际情况选择对应结论即可，不要编造成功。')
  } else {
    lines.push('- 当前节点没有可选结论；完成任务后直接给出简短总结即可。')
  }
  lines.push(
    '- 完成后用中文给出简短总结：做了什么、关键命令与结果、交付物文件名。',
    '',
    '请现在开始执行。',
  )
  return lines.join('\n')
}

function buildFlowToolDefinition({ agent, state }) {
  return {
    name: FLOW_TOOL_NAME,
    description: '提交当前工作流节点的结论选择；conclusion 必须是当前节点结论列表中的名称，只有第一次有效选择生效。',
    parameters: {
      type: 'object',
      properties: { conclusion: { type: 'string', description: '选择的结论名称' } },
      required: ['conclusion'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      if (exec?.agent && exec.agent !== agent) return { ok: false, code: 'SUBAGENT_NOT_ALLOWED', message: '只有当前节点的 Agent 可以选择结论。' }
      if (state.selection) return { ok: true, accepted: false, conclusion: state.selection.label }
      const conclusion = String(input.conclusion ?? '').trim()
      const outcomes = readFlowOutcomes(state.node)
      const outcome = conclusion ? outcomes.find(item => String(item.label ?? '').trim() === conclusion) : undefined
      if (!outcome) {
        const allowed = outcomes.map(item => String(item.label ?? '')).filter(Boolean)
        return { ok: false, code: 'UNKNOWN_CONCLUSION', message: '结论名称不在当前节点的结论列表中。' + (allowed.length ? '允许的结论：' + allowed.join('、') : '当前节点没有可选结论。') }
      }
      state.selection = { label: String(outcome.label ?? ''), outcome }
      return { ok: true, accepted: true, conclusion: state.selection.label }
    },
  }
}

async function createWorkAgent(env, sessionId) {
  const { ctx, agents, presets, presetId, agentOptions, cwd, logger, workspaceGroup } = env
  const handle = await agents.create({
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
  return { handle, agent }
}

function attachWorkListeners(env, agent, outcomeRef, agentErrorRef) {
  const firstSeq = agent.session.seq
  const stopEvents = env.ctx.on('session/event', (session, event) => {
    if (session !== agent.session || event.seq < firstSeq) return
    const outcome = outcomeRef.current
    if (event.type === 'turn/start') { outcome.started = true; outcome.reason = undefined; return }
    if (!outcome.started) return
    if (event.type === 'assistant/message') {
      const joined = extractText(event.data?.message?.content || '')
      if (joined) outcome.text = joined
    }
    if (event.type === 'turn/end') outcome.reason = event.data?.reason
  })
  let stopAgentErrors = () => {}
  try {
    stopAgentErrors = env.ctx.on('agent/error', payload => { if (payload?.agent === agent) agentErrorRef.current = payload.error })
  } catch {}
  return { stopEvents, stopAgentErrors }
}

async function driveWorkAgent(agent, subagents) {
  while (true) {
    await agent.whenIdle()
    const idleSeq = agent.session.seq
    if (!await subagents?.waitForTreeWork(agent) && agent.status === 'idle' && agent.session.seq === idleSeq) break
  }
}

function finishWorkError(outcome, agentError) {
  const reason = outcome.reason
  if (reason?.kind === 'error') return workError('WORK_EXECUTION_FAILED', '执行节点 worker 失败：' + (reason.error?.code || 'ERROR') + ' ' + (reason.error?.message || ''))
  if (agentError) return workError('WORK_EXECUTION_FAILED', '执行节点 worker 失败：' + (agentError.code || 'ERROR') + ' ' + (agentError.message || ''))
  return workError('WORK_INCOMPLETE', '执行节点 worker 未正常完成（' + String(reason?.kind || 'unknown') + '）。')
}

async function runSingleRoundWork(env) {
  if (typeof env.work.policyCheck === 'function') await env.work.policyCheck()
  const outcomeRef = { current: { started: false, text: '', reason: undefined } }
  const agentErrorRef = { current: null }
  const sessionId = 'session-' + randomUUID()
  const { handle, agent } = await createWorkAgent(env, sessionId)
  if (env.abortRef.current) {
    await disposeWorkHandle(env, handle)
    throw workTimeout()
  }
  const listeners = attachWorkListeners(env, agent, outcomeRef, agentErrorRef)
  let disposed = false
  env.cleanup.push(async () => {
    if (disposed) return
    disposed = true
    try { listeners.stopEvents() } catch {}
    try { listeners.stopAgentErrors() } catch {}
    try { await handle?.dispose?.() } catch (error) { env.logger?.warn?.('[work-runner] 释放执行 Agent 失败：' + (error?.message || error)) }
  })
  env.activeAgentRef.current = agent
  const prompt = buildPrompt({ ...env.work, workspaceDir: env.workspaceDir, deliverablesDir: env.deliverablesDir }, { localContext: env.localContext })
  const drive = (async () => {
    agent.followup({ content: [{ type: 'text', text: fitPrompt(prompt, env.maxPromptChars) }], source: { kind: 'user' } })
    await driveWorkAgent(agent, env.subagents)
  })()
  await drive
  try { await env.ctx.get('sessions')?.flush?.(agent.session) } catch {}
  const outcome = outcomeRef.current
  if (outcome.reason?.kind !== 'completed') throw finishWorkError(outcome, agentErrorRef.current)
  const text = String(outcome.text || '').trim()
  const cannot = cannotHandleReason(text)
  if (cannot !== null) throw workError('WORK_CANNOT_HANDLE', cannot)
  const artifacts = await collectDeliverables(env.deliverablesDir)
  return { summary: sanitizeWorkSummary(text, { workspaceDir: env.workspaceDir, deliverablesDir: env.deliverablesDir, cwd: env.cwd }) || '任务已完成。', artifacts }
}

async function runFlowChainWork(env) {
  const { work, flow, maxPromptChars } = env
  const resources = Array.isArray(work.resources) ? work.resources : []
  const state = { node: flow, selection: null }
  const outcomeRef = { current: { started: false, text: '', reason: undefined } }
  const agentErrorRef = { current: null }

  const spawnAgent = async () => {
    const sessionId = 'session-' + randomUUID()
    const { handle, agent } = await createWorkAgent(env, sessionId)
    if (env.abortRef.current) {
      await disposeWorkHandle(env, handle)
      throw workTimeout()
    }
    try {
      const tools = agent.ctx?.tools
      if (typeof tools?.register !== 'function') throw new Error('agent 上下文缺少 tools.register')
      tools.register(buildFlowToolDefinition({ agent, state }))
    } catch (error) {
      await disposeWorkHandle(env, handle)
      throw workError('WORK_RUNNER_UNAVAILABLE', '无法为工作流节点注册结论工具 ' + FLOW_TOOL_NAME + '：' + (error?.message || error))
    }
    const listeners = attachWorkListeners(env, agent, outcomeRef, agentErrorRef)
    let disposed = false
    const dispose = async () => {
      if (disposed) return
      disposed = true
      try { listeners.stopEvents() } catch {}
      try { listeners.stopAgentErrors() } catch {}
      try { await handle?.dispose?.() } catch (error) { env.logger?.warn?.('[work-runner] 释放执行 Agent 失败：' + (error?.message || error)) }
    }
    env.cleanup.push(dispose)
    env.activeAgentRef.current = agent
    return { agent, dispose }
  }

  let active = await spawnAgent()
  let isFirst = true
  let triggerLabel = ''
  let lastText = ''
  while (true) {
    if (env.abortRef.current) {
      await active.dispose()
      throw workTimeout()
    }
    if (typeof work.policyCheck === 'function') await work.policyCheck()
    const prompt = buildFlowNodePrompt(state.node, { work, isFirst, triggerLabel, resources, localContext: env.localContext })
    outcomeRef.current = { started: false, text: '', reason: undefined }
    agentErrorRef.current = null
    active.agent.followup({ content: [{ type: 'text', text: fitPrompt(prompt, maxPromptChars) }], source: { kind: 'user' } })
    await driveWorkAgent(active.agent, env.subagents)
    try { await env.ctx.get('sessions')?.flush?.(active.agent.session) } catch {}
    const outcome = outcomeRef.current
    if (outcome.reason?.kind !== 'completed') throw finishWorkError(outcome, agentErrorRef.current)
    lastText = String(outcome.text || '').trim()
    const selection = state.selection
    state.selection = null
    const next = selection?.outcome?.next
    if (!selection || !next || typeof next !== 'object' || Array.isArray(next)) break
    triggerLabel = selection.label
    isFirst = false
    state.node = next
    if (selection.outcome.newSession === true) {
      await active.dispose()
      active = await spawnAgent()
    }
  }
  const artifacts = await collectDeliverables(env.deliverablesDir)
  return { summary: sanitizeWorkSummary(lastText, { workspaceDir: env.workspaceDir, deliverablesDir: env.deliverablesDir, cwd: env.cwd }) || '任务已完成。', artifacts }
}

export function createDshWorkRunner(ctx, { logger, resolveModel, maxPromptChars = 48000, workspaceGroup, localContextProvider } = {}) {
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
    let localContext = null
    if (typeof localContextProvider === 'function') {
      try { localContext = await localContextProvider(work) }
      catch (error) { logger?.warn?.('[work-runner] 获取本机能力快照失败，简报将缺少本机环境信息：' + (error?.message || error)) }
    }

    const preset = await presets.resolve('standard')
    const presetId = preset.id

    const deadlineMs = Date.parse(String(work.deadlineAt || ''))
    const budget = Number.isFinite(deadlineMs) ? deadlineMs - Date.now() - 500 : 120000
    if (budget <= 0) throw workError('WORK_TIMEOUT', '任务剩余时间不足，未开始执行。')
    const timeoutMs = Math.max(1000, budget)
    const activeAgentRef = { current: null }
    const abortRef = { current: false }
    let timeoutTimer
    const timeout = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        abortRef.current = true
        try { activeAgentRef.current?.cancel({ kind: 'user' }) } catch {}
        reject(workTimeout())
      }, timeoutMs)
      timeoutTimer.unref?.()
    })
    const flow = work.flow && typeof work.flow === 'object' && !Array.isArray(work.flow) ? work.flow : null
    const env = {
      ctx, logger, work, flow, workspaceDir, deliverablesDir, cwd, presetId, agentOptions, agents, presets,
      maxPromptChars, localContext, subagents: ctx.get('subagents'), workspaceGroup, activeAgentRef, abortRef, cleanup: [],
    }
    try {
      return await Promise.race([flow ? runFlowChainWork(env) : runSingleRoundWork(env), timeout])
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      for (const dispose of env.cleanup.splice(0).reverse()) { try { await dispose() } catch {} }
    }
  }
}

export { buildPrompt as buildWorkPrompt, extractText as extractWorkText }
