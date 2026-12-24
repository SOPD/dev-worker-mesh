// DSH 模型目录与真实探测的薄适配层；不读取或复制 DSH 的配置文件。
function cleanSelection(value) {
  if (!value || typeof value !== 'object') return null
  const provider = String(value.provider || '').trim(); const model = String(value.model || '').trim()
  if (!provider || !model) return null
  return { provider, model, ...(value.reasoningEffort ? { reasoningEffort: String(value.reasoningEffort) } : {}) }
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
      } catch { /* 单个提供方目录失败不遮蔽其他模型 */ }
    }
    return { defaultSelection: selection, models }
  }
  const probe = async selection => {
    const llm = ctx.get('llm')
    if (!llm) return { ok: false, message: 'DSH LLM 服务不可用' }
    const signal = AbortSignal.timeout(25000)
    let finished = false
    try {
      for await (const chunk of llm.stream({
        ...selection,
        messages: [{ role: 'user', content: [{ type: 'text', text: '只回复 OK。' }] }],
        maxTokens: 8, signal, purpose: 'dev-worker-model-check',
      })) {
        if (chunk?.type === 'finish') { finished = true; break }
      }
      return finished ? { ok: true, message: '模型返回了完整响应。' } : { ok: false, message: '模型流没有正常结束。' }
    } catch (error) {
      return { ok: false, message: error?.name === 'TimeoutError' ? '模型请求超时。' : String(error?.message || error).slice(0, 500) }
    }
  }
  const resolve = binding => {
    if (binding?.mode === 'fixed') {
      return binding.provider && binding.model ? cleanSelection({ provider: binding.provider, model: binding.model, reasoningEffort: binding.reasoningEffort }) : null
    }
    return cleanSelection(ctx.get('agentDefaultModel')?.currentSelection?.())
  }
  return { catalog, probe, resolve }
}

export async function composeWorkflowDraft(ctx, selection, input = {}) {
  const description = String(input.description || '').trim().slice(0, 4000)
  if (!description) throw new Error('请先描述希望工作流完成什么。')
  if (!selection?.provider || !selection?.model) throw new Error('当前没有可用于生成工作流的模型。')
  const llm = ctx.get('llm'); if (!llm) throw new Error('DSH LLM 服务不可用。')
  const resources = (Array.isArray(input.resources) ? input.resources : []).map(item => ({ id: item.id, name: item.name, kind: item.kind, actions: item.actions || [], allowed: (item.ceiling || []).map(g => g.action) }))
  const system = [
    '你是工作流草稿生成器。只能从节点现有资源和动作中组合草稿，不能创造工具、动作、地址或凭据。',
    '输出一个 JSON 对象，不要 Markdown，不要解释。结构：{"name":"名称","description":"将做什么","resources":["资源 id"],"permissions":[{"resourceId":"资源 id","action":"动作名","required":true或false}]}。',
    '若描述需要的能力在节点资源和动作中不存在，仍选最接近的资源并在 description 中明确说明缺口；不要声称能够执行缺少的能力。权限只是向节点申请，不能扩大节点上限。执行所需的动作标 required:true，仅属可选许可的才标 false。',
  ].join('\n')
  const user = JSON.stringify({ request: description, actions: input.actions || {}, resources })
  let text = ''
  try {
    for await (const chunk of llm.stream({ ...selection, system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens: 1200, signal: AbortSignal.timeout(45000), purpose: 'dev-worker-workflow-draft' })) {
      if (chunk?.type === 'text-delta') text += chunk.text || ''
    }
  } catch (error) { throw new Error('模型生成失败：' + String(error?.message || error).slice(0, 300)) }
  const match = text.match(/\{[\s\S]*\}/); if (!match) throw new Error('模型没有返回可识别的工作流 JSON。')
  let raw; try { raw = JSON.parse(match[0]) } catch { throw new Error('模型返回的 JSON 无法解析。') }
  const validResources = new Set(resources.map(item => item.id)); const validActions = new Map(resources.map(item => [item.id, new Set(item.actions)]))
  const picked = [...new Set(Array.isArray(raw.resources) ? raw.resources : [])].filter(id => validResources.has(id))
  const permissions = (Array.isArray(raw.permissions) ? raw.permissions : []).filter(item => picked.includes(item?.resourceId) && validActions.get(item.resourceId)?.has(item?.action)).map(item => ({ resourceId: item.resourceId, action: item.action, scope: {}, required: item.required === true }))
  return { name: String(raw.name || '').trim().slice(0, 160) || description.slice(0, 60), description: String(raw.description || description).trim().slice(0, 4000), resources: picked, permissions }
}
