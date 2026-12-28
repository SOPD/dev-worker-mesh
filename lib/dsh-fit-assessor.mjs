import { MESH_GLOSSARY } from './mesh-briefing.mjs'
import { extractJsonObjects, parseJsonLenient } from './workflow-draft-json.mjs'

const FIT_TIMEOUT_MS = 20000
const FIT_MAX_TOKENS = 400
const FIT_TITLE_LIMIT = 500
const FIT_DESCRIPTION_LIMIT = 20000
const FIT_MATCHED_FIELD_LIMIT = 200
const FIT_REASON_LIMIT = 500

function fitError(code, message) {
  return Object.assign(new Error(message), { code })
}

function finishKind(reason) {
  return typeof reason === 'string' ? reason : reason?.kind
}

function asTrimmedText(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text ? text.slice(0, max) : null
}

function parseFitResponse(text) {
  for (const span of extractJsonObjects(String(text || ''))) {
    const value = parseJsonLenient(span.text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  }
  return null
}

function normalizeFitResult(value) {
  if (value.verdict !== 'local' && value.verdict !== 'forward') throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断返回了非法 verdict，必须是 local 或 forward。')
  if (typeof value.workflowMatched !== 'boolean') throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断返回了非法 workflowMatched，必须是布尔值。')
  const reason = asTrimmedText(value.reason, FIT_REASON_LIMIT)
  return {
    verdict: value.verdict,
    workflowMatched: value.workflowMatched,
    matchedWorkflowId: value.verdict === 'local' ? asTrimmedText(value.matchedWorkflowId, FIT_MATCHED_FIELD_LIMIT) : null,
    matchedWorkflowName: value.verdict === 'local' ? asTrimmedText(value.matchedWorkflowName, FIT_MATCHED_FIELD_LIMIT) : null,
    ...(reason ? { reason } : {}),
  }
}

function buildFitSystemPrompt(mode) {
  return [
    '你是 dev-worker-mesh 的本机适配推断器，在任务分发前判断一个任务应否由当前节点本机执行。',
    '',
    '术语：',
    ...MESH_GLOSSARY.map(item => `- ${item.term}：${item.definition}`),
    '',
    '输出要求：只输出一个 JSON 对象，不要 Markdown、代码围栏、解释或任何其他字符。结构：{"verdict":"local 或 forward","workflowMatched":true 或 false,"matchedWorkflowId":"匹配工作流 id，没有则 null","matchedWorkflowName":"匹配工作流名称，没有则 null","reason":"一句话理由"}。',
    'verdict 只能是 local 或 forward；workflowMatched 只能是 true 或 false。',
    '',
    '判断规则：',
    '- 这是一次无工具、无 agent 的单轮判断：不要探索，不要调用工具，不要假设输入之外的任何信息。',
    '- 只依据 user 消息中的任务（title、description、workflow）与 local 本机能力快照判断；local 就是当前执行节点的真实能力边界。',
    '- 不得因为本机存在通用 work 执行器或任意资源就判 local。',
    '- 只有本机存在与任务目标明确匹配的已发布可用工作流，且快照中的环境与资源支持执行时，才输出 workflowMatched:true 与 verdict:"local"，并在 matchedWorkflowId/matchedWorkflowName 给出该工作流。',
    '- 其余情况一律输出 verdict:"forward"；无法确定时 forward。',
    '- 不要泄露或编造任何凭据、口令或令牌；local 快照中不包含任何凭据。',
    ...(mode === 'workflow-auto' ? ['- 当前节点处于 workflow-auto 模式：matchedWorkflowId 只能从 local 快照 workflows 列表中选择；列表中没有合适工作流时输出 verdict:"forward"，不要选择列表之外的编号。'] : []),
  ].join('\n')
}

export function createDshFitAssessor(ctx, { logger, resolveModel, localContextProvider } = {}) {
  return async function assessFit(input = {}) {
    const { taskId, title, description, workflow, callerNodeId, mode, autoOnly } = input
    let localContext = null
    if (typeof localContextProvider === 'function') {
      try {
        localContext = await localContextProvider({ callerNodeId: callerNodeId || null, autoOnly: autoOnly === true, mode: mode || null })
      } catch (error) {
        logger?.warn?.('[fit-assessor] 任务 ' + taskId + ' 获取本机能力快照失败：' + (error?.message || error))
        throw fitError('FIT_ASSESSMENT_FAILED', '无法获取本机能力快照，不能进行本机适配推断。')
      }
    }
    const selection = typeof resolveModel === 'function' ? resolveModel() : null
    if (!selection?.provider || !selection?.model) throw fitError('FIT_ASSESSMENT_FAILED', '没有可用的模型配置，无法进行本机适配推断。')
    const llm = ctx.get('llm')
    if (typeof llm?.stream !== 'function') throw fitError('FIT_ASSESSMENT_FAILED', 'DSH LLM 服务不可用。')
    const user = JSON.stringify({
      task: {
        title: String(title || '').slice(0, FIT_TITLE_LIMIT),
        description: String(description || '').slice(0, FIT_DESCRIPTION_LIMIT),
        workflow: String(workflow || ''),
      },
      local: localContext ?? null,
    })
    let text = ''
    let finish = null
    try {
      for await (const chunk of llm.stream({
        ...selection,
        system: buildFitSystemPrompt(mode),
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        maxTokens: FIT_MAX_TOKENS,
        signal: AbortSignal.timeout(FIT_TIMEOUT_MS),
        purpose: 'dev-worker-fit-assessment',
      })) {
        if (chunk?.type === 'text-delta') text += chunk.text || ''
        else if (chunk?.type === 'finish') finish = chunk
      }
    } catch (error) {
      const detail = error?.name === 'TimeoutError' ? '超时' : String(error?.message || error).slice(0, 300)
      logger?.warn?.('[fit-assessor] 任务 ' + taskId + ' 本机适配推断模型调用失败：' + detail)
      throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断模型调用失败：' + detail)
    }
    if (!finish) {
      logger?.warn?.('[fit-assessor] 任务 ' + taskId + ' 本机适配推断的模型流没有正常结束。')
      throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断的模型流没有正常结束。')
    }
    const kind = finishKind(finish.reason)
    if (kind === 'error' || kind === 'aborted') {
      const message = String(finish.reason?.failure?.message || finish.reason?.message || kind).slice(0, 300)
      logger?.warn?.('[fit-assessor] 任务 ' + taskId + ' 本机适配推断模型返回错误：' + message)
      throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断模型返回错误：' + message)
    }
    const value = parseFitResponse(text)
    if (!value) {
      const detail = text.trim() ? '模型没有返回可解析的 JSON 对象。' : '模型返回了空响应。'
      logger?.warn?.('[fit-assessor] 任务 ' + taskId + ' 本机适配推断失败：' + detail)
      throw fitError('FIT_ASSESSMENT_FAILED', '本机适配推断失败：' + detail)
    }
    return normalizeFitResult(value)
  }
}
