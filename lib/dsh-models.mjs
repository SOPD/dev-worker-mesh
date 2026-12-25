import { normalizeFlowDefinition } from './node-configuration.mjs'
import { extractJsonObjects, pickWorkflowDraftCandidate } from './workflow-draft-json.mjs'

function cleanSelection(value) {
  if (!value || typeof value !== 'object') return null
  const provider = String(value.provider || '').trim(); const model = String(value.model || '').trim()
  if (!provider || !model) return null
  return { provider, model, ...(value.reasoningEffort ? { reasoningEffort: String(value.reasoningEffort) } : {}) }
}

function finishKind(reason) {
  return typeof reason === 'string' ? reason : reason?.kind
}

function finishFailureMessage(reason) {
  const failure = reason?.failure && typeof reason.failure === 'object' ? reason.failure : {}
  const fallback = finishKind(reason) === 'aborted' ? '模型调用被中止或超时。' : '模型调用没有提供错误详情。'
  const message = String(failure.message || fallback).trim().slice(0, 500)
  const code = String(failure.code || '').trim()
  const detail = code ? `${message}（${code}）` : message
  const hint = code === 'UNSUPPORTED_REASONING_EFFORT' ? ' 当前模型不支持所选推理强度，请在节点配置中把推理强度留空或改为模型支持的值，保存、自检并应用后再试。' : ''
  return `${finishKind(reason) === 'aborted' ? '模型调用已中止' : '模型调用失败'}：${detail}${hint}`
}

export function createDshModelAccess(ctx) {
  const catalog = async () => {
    const llm = ctx.get('llm')
    const selection = cleanSelection(ctx.get('agentDefaultModel')?.currentSelection?.())
    if (!llm) return { defaultSelection: selection, models: [], error: 'DSH LLM 服务不可用' }
    const models = []
    for (const provider of llm.listProviders?.() || []) {
      try {
        for (const model of await llm.listModels(provider.id)) models.push({ provider: provider.id, providerName: provider.name || provider.id, id: model.id, name: model.name || model.id })
      } catch {}
    }
    return { defaultSelection: selection, models }
  }
  const probe = async selection => {
    const llm = ctx.get('llm')
    if (!llm) return { ok: false, message: 'DSH LLM 服务不可用' }
    const signal = AbortSignal.timeout(25000)
    let finish = null
    try {
      for await (const chunk of llm.stream({
        ...selection,
        messages: [{ role: 'user', content: [{ type: 'text', text: '只回复 OK。' }] }],
        maxTokens: 8, signal, purpose: 'dev-worker-model-check',
      })) {
        if (chunk?.type === 'finish') { finish = chunk; break }
      }
    } catch (error) {
      return { ok: false, message: error?.name === 'TimeoutError' ? '模型请求超时。' : String(error?.message || error).slice(0, 500) }
    }
    if (!finish) return { ok: false, message: '模型流没有正常结束。' }
    const kind = finishKind(finish.reason)
    if (kind === 'error' || kind === 'aborted') return { ok: false, message: finishFailureMessage(finish.reason) }
    if (kind === 'max-tokens') return { ok: true, message: '模型已响应，但达到探测输出上限。' }
    return { ok: true, message: '模型返回了完整响应。' }
  }
  const resolve = binding => {
    if (binding?.mode === 'fixed') {
      return binding.provider && binding.model ? cleanSelection({ provider: binding.provider, model: binding.model, reasoningEffort: binding.reasoningEffort }) : null
    }
    return cleanSelection(ctx.get('agentDefaultModel')?.currentSelection?.())
  }
  return { catalog, probe, resolve }
}

export const COMPOSE_INPUT_LIMIT = 20000

const REPAIR_FOCUS_LIMIT = 6000
const REPAIR_TIMEOUT_MS = 90000

async function repairDraftJson(llm, selection, focus) {
  let retryText = ''
  let retryFinish = null
  try {
    for await (const chunk of llm.stream({
      ...selection,
      system: '你是 JSON 修复器。用户消息里是一段可能带有语法错误的 JSON 内容。把它修正为一个合法 JSON 对象：保留原有字段与内容，只修复语法问题，例如尾逗号、缺失值、未转义字符。整个回复只能输出这一个 JSON 对象，不要 Markdown、代码围栏、解释或任何其他字符。',
      messages: [{ role: 'user', content: [{ type: 'text', text: '把下面的内容修正为合法 JSON 对象：\n' + focus }] }],
      maxTokens: 4000,
      signal: AbortSignal.timeout(REPAIR_TIMEOUT_MS),
      purpose: 'dev-worker-workflow-draft-repair',
    })) {
      if (chunk?.type === 'text-delta') retryText += chunk.text || ''
      else if (chunk?.type === 'finish') retryFinish = chunk
    }
  } catch { return null }
  if (retryFinish) {
    const retryKind = finishKind(retryFinish.reason)
    if (retryKind === 'error' || retryKind === 'aborted') throw new Error(finishFailureMessage(retryFinish.reason))
  }
  const picked = pickWorkflowDraftCandidate(retryText)
  return picked ? picked.value : null
}

export async function composeWorkflowDraft(ctx, selection, input = {}) {
  const description = String(input.description || '').trim()
  if (!description) throw new Error('请先描述希望工作流完成什么。')
  if (description.length > COMPOSE_INPUT_LIMIT) throw new Error(`生成输入超过 ${COMPOSE_INPUT_LIMIT} 字符上限（当前 ${description.length}），请精简内容或拆分后重试。`)
  if (!selection?.provider || !selection?.model) throw new Error('当前没有可用于生成工作流的模型。')
  const llm = ctx.get('llm'); if (!llm) throw new Error('DSH LLM 服务不可用。')
  const resources = (Array.isArray(input.resources) ? input.resources : []).map(item => ({ id: item.id, name: item.name, kind: item.kind, actions: item.actions || [], allowed: (item.ceiling || []).map(g => g.action) }))
  const resourceTypes = Object.fromEntries(Object.entries(input.resourceTypes || {}).map(([kind, type]) => [kind, { label: type.label, actions: type.actions, locator: type.locator }]))
  const system = [
    '你是工作流草稿生成器。优先复用节点现有资源；当现有资源与动作无法满足需求时，可以在 proposedResources 中提议新增资源。你绝不能创造工具或新的动作类型，也绝不能输出任何凭据值、口令、令牌、secret 或已有凭据的引用。',
    '输出一个 JSON 对象，不要 Markdown，不要解释。结构：{"name":"工作流名称","description":"简洁的步骤说明","flow":节点流程树,"resources":["现有资源 id 或提议资源的 key"],"permissions":[{"resourceId":"现有资源 id 或提议资源的 key","action":"动作名","required":true 或 false}],"proposedResources":[{"key":"提议资源的临时标识，如 new-1","name":"资源名称","kind":"local|git|svn|zentao 之一","locator":"资源地址或路径","auth":{"method":"none|token|basic","username":"可选"},"ceiling":[{"action":"该类型支持的动作名","scope":{}}]}]}。整个回复只能有这一个 JSON 对象，flow 必须写在同一对象内；不要在 JSON 前后输出说明文字、Markdown 代码围栏或示例块。',
    'flow 是工作流的节点树，必填且不能为空。节点由 name（节点短名）、task（该节点要完成的具体任务）、outcomes（结论数组，至少一条）组成；每条结论含 label（结论名）、next（选择该结论后进入的后续节点，同形节点对象；流程到此结束则为 null）、newSession（true 表示该后续节点在独立新 session 执行，false 表示沿用当前 session；next 为 null 时填 false）。节点没有 id，除 name、task、outcomes 外不要输出其他字段。name 用简短动宾短语；task 写给执行该节点的 AI，说明要做什么、做到什么程度、产出什么；label 简短明确，如"检查通过""发现问题""无法完成"。',
    'flow 规则：至少一个启动节点作为根节点，每个节点至少一条结论；流程不止一步时至少一条结论要有后续节点，分支结论互斥并覆盖主要结果，树保持精简、层级不宜过深。节点、任务与结论必须来自你对需求的规划：用户只给项目介绍时，也要据此规划一个简洁可执行的工作流（如读取与梳理代码、分析与评审、汇总结论），为每个节点命名并写清任务，而不是只输出名称和简介；不要把用户粘贴的流水线原文照抄为某个节点的 task。示例 flow：{"name":"读取并梳理代码","task":"读取源码目录，梳理模块结构与入口，输出要点清单","outcomes":[{"label":"梳理完成","next":{"name":"分析改进点","task":"基于梳理结果分析可改进之处并按严重程度列出","outcomes":[{"label":"分析完成","next":null,"newSession":false}]},"newSession":false},{"label":"无法读取","next":null,"newSession":false}]}。',
    '规则：现有资源 id 只能来自给定 resources 列表；动作只能是对应资源类型 actions 中的值，并须在 ceiling 中声明。提议新资源时 key 必须唯一，并在 resources 与 permissions 中引用；新资源缺少地址等必填信息时不要编造空壳，改为在 description 中说明缺口。登录方式只用 auth.method 表达，凭据一律由用户随后在节点资源页填写，绝不要输出。description 要简洁概括步骤，不要把用户粘贴的 Jenkinsfile 等原文当作 description。权限只是向节点申请，不能扩大节点上限；执行所需动作标 required:true，可选许可标 false。',
  ].join('\n')
  const user = JSON.stringify({ request: description, actions: input.actions || {}, resources, resourceTypes })
  let text = ''
  let finish = null
  try {
    for await (const chunk of llm.stream({ ...selection, system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens: 4000, signal: AbortSignal.timeout(90000), purpose: 'dev-worker-workflow-draft' })) {
      if (chunk?.type === 'text-delta') text += chunk.text || ''
      else if (chunk?.type === 'finish') finish = chunk
    }
  } catch (error) { throw new Error('模型生成失败：' + String(error?.message || error).slice(0, 300)) }
  if (!finish) throw new Error('模型流没有正常结束。')
  const kind = finishKind(finish.reason)
  if (kind === 'error' || kind === 'aborted') throw new Error(finishFailureMessage(finish.reason))
  let raw = null
  if (kind === 'max-tokens') {
    const limit = finish.reason?.maxTokens ?? 4000
    const truncated = `模型输出达到 token 上限（${limit}），工作流 JSON 被截断。请精简描述后重试。`
    const picked = pickWorkflowDraftCandidate(text)
    if (!picked) throw new Error(truncated)
    raw = picked.value
  } else {
    if (!text.trim()) throw new Error('模型返回了空响应。')
    const spans = extractJsonObjects(text)
    if (!spans.length) throw new Error('模型没有返回可识别的工作流 JSON。')
    const picked = pickWorkflowDraftCandidate(text)
    if (picked) raw = picked.value
    else {
      let longest = spans[0]
      for (const span of spans) if (span.text.length > longest.text.length) longest = span
      raw = await repairDraftJson(llm, selection, longest.text.slice(0, REPAIR_FOCUS_LIMIT))
    }
    if (!raw) throw new Error('模型返回的 JSON 无法解析。')
  }
  const validResources = new Set(resources.map(item => item.id)); const validActions = new Map(resources.map(item => [item.id, new Set(item.actions)]))
  const proposedResources = (Array.isArray(raw.proposedResources) ? raw.proposedResources : []).filter(item => item && typeof item === 'object' && !Array.isArray(item))
  const proposalKeys = new Set(proposedResources.map(item => String(item.key ?? '').trim()).filter(Boolean))
  const picked = [...new Set((Array.isArray(raw.resources) ? raw.resources : []).map(value => String(value ?? '').trim()))].filter(id => validResources.has(id) || proposalKeys.has(id))
  const permissions = (Array.isArray(raw.permissions) ? raw.permissions : []).filter(item => {
    const resourceId = item?.resourceId
    if (!picked.includes(resourceId)) return false
    if (proposalKeys.has(resourceId)) return true
    return validActions.get(resourceId)?.has(item?.action)
  }).map(item => ({ resourceId: item.resourceId, action: item.action, scope: {}, required: item.required === true }))
  const name = String(raw.name || '').trim().slice(0, 160)
  const composedDescription = String(raw.description || raw.name || '').trim().slice(0, 4000)
  return { name, description: composedDescription, flow: normalizeFlowDefinition(raw.flow), resources: picked, permissions, proposedResources }
}
