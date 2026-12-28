import { ACTION_DEFINITIONS } from './node-configuration.mjs'

export const MESH_GLOSSARY = [
  { term: '协作网络', definition: '由已关联节点互联形成的网络；既指 worker 节点互联的网络机制，也指参与互联的节点所构成的实体。' },
  { term: '节点', definition: '一个具有独立 nodeId 的 dev-worker-mesh 实例；经节点关联加入协作网络。' },
  { term: '关联节点', definition: '已交换关联凭据并互相保存的直接邻居节点。' },
  { term: '源节点', definition: '提交任务、保存该任务的任务文件夹并接收结果的唯一节点。' },
  { term: '任务邀请（offer）', definition: '请节点评估是否接受任务的邀请；收到邀请不等于已执行。' },
  { term: '候选', definition: '收到任务邀请、可以评估是否接受的已关联节点。' },
  { term: '执行节点（获授）', definition: '被源节点授予执行权的唯一候选节点；同一任务同一时间只有一个。' },
  { term: '中间节点', definition: '只转发任务邀请、不接触结果与产物的关联节点。' },
  { term: '传播过滤器（seenNodes）', definition: '随邀请包装逐跳传递的已覆盖节点集合；包含已选择直接投递或已处理该邀请的节点。它是压缩的发送优化，不证明对方已收到；过滤器有假阳性，直接收件节点不因自己出现在过滤器中而跳过处理。' },
  { term: '广播目标', definition: '当前全部关联节点（有地址）减去传播过滤器判定的已覆盖节点；不按在线状态排除，没有最大跳数。' },
  { term: '广播', definition: '向所有广播目标并发发送同一任务邀请；任务仍只由一个节点执行。' },
  { term: '提交结果', definition: '任务完成后的结果提交。默认且当前唯一的去向是任务源节点：结果摘要与结果文件直接提交到源节点中该任务的任务文件夹（output/），不经过中间节点，也不需要选择接收节点。' },
  { term: '本机适配推断', definition: '不调用工具、不探索，只依据本机环境、已配置资源与已发布工作流判断任务应在本机执行还是转发。' },
  { term: '工作流匹配', definition: '本机存在与任务目标匹配的已发布且当前可用的工作流。' },
]

const BRIEFING_DESCRIPTION_LIMIT = 220
const BRIEFING_WORKFLOW_LIMIT = 8
const BRIEFING_RESOURCE_LIMIT = 12
const BRIEFING_FLOW_SUMMARY_LIMIT = 160
const BRIEFING_WORKFLOW_RESOURCE_LIMIT = 6
const BRIEFING_MATCH_NAME_LIMIT = 120
const BRIEFING_MATCH_ID_LIMIT = 60

export const SCHEDULING_GUIDANCE_DEFAULT_TIER = 'inferred'

const SCHEDULING_GUIDANCE_SECTIONS = {
  declared: [
    '调度许可（仅声明）：',
    '- 本任务只使用：当前工作流或任务随附声明的资源，当前任务的输入、工作目录、临时目录与最终交付物目录，以及运行工具链必需的公开系统文件、库和标准资源。',
    '- 不检索或读取长期记忆、其他 session、其他项目或用户目录；不寻找任何未声明的资源。',
    '- 简报中的“本机已配置资源”“本机已发布工作流”只是能力说明，不是本任务的许可；缺少信息时报告缺口，不要自行扩大范围。',
    '- 网页或网络内容只有当前任务明确提出需要时才使用。',
    '- 以上范围是行为要求，不构成技术隔离或访问控制保证；如果你创建子代理，必须让子代理同样遵守。',
  ],
  inferred: [
    '调度许可（自动推断）：',
    '- 默认关注当前任务的 session 与工作目录内文件；可以自行判断是否需要其他资源，只在确有需要时再查找。',
  ],
}

function resolveSchedulingGuidance(value) {
  return value === 'declared' || value === 'global' ? value : SCHEDULING_GUIDANCE_DEFAULT_TIER
}

function formatSchedulingGuidanceLines(value) {
  return SCHEDULING_GUIDANCE_SECTIONS[resolveSchedulingGuidance(value)] || null
}

function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : text.slice(0, max) + '…'
}

function actionLabel(action) {
  const definition = ACTION_DEFINITIONS[action]
  return definition ? `${definition.label}（${action}）` : String(action)
}

function actionList(actions) {
  const labels = (Array.isArray(actions) ? actions : []).map(actionLabel)
  return labels.length ? labels.join('、') : '无'
}

export function formatGlossaryLines() {
  return MESH_GLOSSARY.map(item => `- ${item.term}：${item.definition}`)
}

function formatEnvironmentLine(environment) {
  const facts = []
  if (environment?.platform) facts.push('平台 ' + String(environment.platform))
  if (environment?.arch) facts.push('架构 ' + String(environment.arch))
  if (environment?.release) facts.push('内核 ' + String(environment.release))
  if (environment?.hostname) facts.push('主机名 ' + String(environment.hostname))
  if (environment?.nodeVersion) facts.push('Node ' + String(environment.nodeVersion))
  return facts.length ? facts.join('，') + '。' : ''
}

function formatResourceLines(resources) {
  const list = (Array.isArray(resources) ? resources : []).slice(0, BRIEFING_RESOURCE_LIMIT)
  if (!list.length) return ['- 本机没有已配置的资源。']
  return list.map(resource => {
    const status = resource?.status === 'ok' ? '自检通过' : resource?.status === 'blocked' ? '自检被阻断' : '未自检'
    return `- ${oneLine(resource?.name, 120) || '未命名资源'} [${String(resource?.kind || '?')}] 允许动作上限：${actionList(resource?.ceiling)}；自检已证明动作：${actionList(resource?.provenActions)}；${status}`
  })
}

function formatWorkflowLines(workflows) {
  const list = (Array.isArray(workflows) ? workflows : []).slice(0, BRIEFING_WORKFLOW_LIMIT)
  if (!list.length) return ['- 本机没有已发布的工作流。']
  return list.map(workflow => {
    const parts = [`${oneLine(workflow?.name, 160) || '未命名工作流'}：${oneLine(workflow?.description, BRIEFING_DESCRIPTION_LIMIT)}`]
    const resourceNames = (Array.isArray(workflow?.resources) ? workflow.resources : []).map(value => String(value ?? '').trim()).filter(Boolean)
    if (resourceNames.length) {
      const shown = resourceNames.slice(0, BRIEFING_WORKFLOW_RESOURCE_LIMIT).join('、')
      parts.push('资源范围：' + shown + (resourceNames.length > BRIEFING_WORKFLOW_RESOURCE_LIMIT ? ` 等 ${resourceNames.length} 项` : ''))
    }
    parts.push(workflow?.available === false ? '可用性：当前不可用' : '可用性：可用' + (workflow?.selfChecked ? '（已完成自检）' : '（未自检）'))
    if (workflow?.flowSummary) parts.push('流程概要：' + oneLine(workflow.flowSummary, BRIEFING_FLOW_SUMMARY_LIMIT))
    return '- ' + parts.join('；')
  })
}

function formatMatchLine({ workflowMatched, matchedWorkflowId, matchedWorkflowName }) {
  if (workflowMatched === true) {
    const name = oneLine(matchedWorkflowName, BRIEFING_MATCH_NAME_LIMIT)
    const id = oneLine(matchedWorkflowId, BRIEFING_MATCH_ID_LIMIT)
    const label = [name ? `「${name}」` : '', id ? `（${id}）` : ''].filter(Boolean).join('')
    return `- 本机（当前执行节点）的适配推断已匹配到已发布工作流${label}（workflowMatched=true）。该标志只是提示与展示信息，不构成硬拦截，最终以你对本机环境的判断为准。`
  }
  if (workflowMatched === false) {
    return '- 本机（当前执行节点）未匹配到与任务目标一致的已发布可用工作流（workflowMatched=false）。该标志只是提示与展示信息，不构成硬拦截。'
  }
  return '- 任务未携带工作流匹配信息（workflowMatched 未知），请按本机环境自行判断。'
}

export function buildMeshBriefing(localContext, { workflowMatched, matchedWorkflowId, matchedWorkflowName, schedulingGuidance } = {}) {
  const context = localContext && typeof localContext === 'object' && !Array.isArray(localContext) ? localContext : null
  const lines = [
    '## dev-worker-mesh 插件简报',
    '',
    '角色与边界：',
    '- 你是 dev-worker-mesh 协作网络中执行节点上的 worker，只在当前机器的任务工作区内执行已授权任务。',
    '- 你不需要向用户提问或等待确认；任务的提交、适配推断、广播、授予与结果提交都由节点程序负责。',
    '- 任务结果默认提交到任务源节点：把最终交付物保存到本任务的“最终交付物目录”，节点程序会把它们写入源节点该任务的任务文件夹；不要自行选择或联系其他接收节点。',
    '',
    '术语：',
    ...formatGlossaryLines(),
    '',
  ]
  if (context) {
    const environmentLine = formatEnvironmentLine(context.environment)
    lines.push('本机环境：', environmentLine || '- 未获取到本机环境信息。')
    lines.push('', '本机已配置资源：', ...formatResourceLines(context.resources))
    lines.push('', '本机已发布工作流：', ...formatWorkflowLines(context.workflows))
  } else {
    lines.push('本机环境：', '- 未获取到本机能力快照；不要假设存在任何未提供的资源或工作流。')
  }
  lines.push(
    '',
    '任务工作流匹配：',
    formatMatchLine({ workflowMatched, matchedWorkflowId, matchedWorkflowName }),
  )
  const guidanceLines = formatSchedulingGuidanceLines(schedulingGuidance)
  if (guidanceLines) lines.push('', ...guidanceLines)
  lines.push(
    '',
    '判断规则：',
    '- 首要任务不是探索：不要先调用工具、扫描目录或探测网络来试错。',
    '- 只依据上面提供的本机环境、资源与已发布工作流判断；这些就是当前节点的真实能力边界，不要假设存在其他未列出的能力。',
    '- 如果没有找到与任务目标匹配的已发布可用工作流，或本机环境明显不适合执行：最终回答第一行写 CANNOT_COMPLETE: 原因，然后立即停止；不要先调用工具试错。',
    '- 不要自行调用工具转发、广播任务或连接其他节点；这些由节点程序负责。',
    '- 不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物。',
  )
  return lines.join('\n')
}
