export const SUITES = ['smoke', 'regression', 'full']

export function selectCases(allCases, { suite, caseIds = [] }) {
  if (caseIds.length) {
    const byId = new Map(allCases.map(item => [item.id, item]))
    const selected = []
    const missing = []
    for (const id of caseIds) {
      const found = byId.get(id)
      if (found) selected.push(found)
      else missing.push(id)
    }
    if (missing.length) throw Object.assign(new Error(`未知用例 ID：${missing.join(', ')}`), { code: 'UNKNOWN_CASE' })
    return selected
  }
  if (!suite) throw Object.assign(new Error('必须指定 --suite 或 --case'), { code: 'NO_SELECTION' })
  return allCases.filter(item => item.suites.includes(suite))
}

export function formatList(cases) {
  const lines = ['ID        优先级  套件                          标题']
  for (const item of cases) {
    lines.push(`${item.id.padEnd(10)} ${item.priority.padEnd(6)}  ${item.suites.join(',').padEnd(28)}  ${item.title}`)
  }
  return lines.join('\n')
}

export function formatCatalog(cases, { generatedAt, suiteFilter } = {}) {
  const lines = [
    '# Podman 多节点组网测试用例目录',
    '',
    `- 生成时间：${generatedAt}`,
    `- 用例总数：${cases.length}`,
    '- 套件说明：smoke 为核心冒烟集；regression 为回归集（含 smoke 全部用例）；full 为全量集。',
    '- 需求编号：REQ-LINK-01、REQ-ROUTE-01..04、REQ-WORK-01、REQ-FILE-01、REQ-AUTH-01..02、REQ-STATE-01、REQ-FAULT-01..02。',
    '- 注意：ROUTE-007 的 workRunner 为测试专用 stub，不是 DSH Agent，仅验证通用 work 的自动路由与产物回传。',
    '- 注意：容器控制面 /lab 接口仅供测试驱动使用，canAccessHuman 固定允许，严禁用于真实环境。',
    '- 协议版本：节点协议为 PROTOCOL_VERSION=5。任务级 selectionMs 为遴选窗口（源节点节点默认可由 LAB_SELECTION_MS 配置，任务可覆盖）；taskDeadlineMs 为任务总寿命，创建时固化为 spec.expiresAt；offer、accept、attempt 统一按 expiresAt 过期，遴选窗口结束仍无候选时之后第一个 accept 立即授予，expiresAt 到达一律失败为 NO_CANDIDATE_CONNECTED。',
    '- 广播规则：源节点本机不适合后按 seenNodes 传播过滤器固定广播，目标为全部有地址的关联节点减去过滤器判定的已覆盖节点，无 online 过滤、无跳数上限；每跳加入自身和有出站凭据的新目标再转发，按 offerId 去重。',
    '- 适配推断边界：测试床未注入 fitAssessor，通用 work 走无适配推断的旧本地/广播路径；fitAssessor 的 local/forward 推断边界由产品单测 test/work-routing.test.mjs 覆盖。',
  ]
  if (suiteFilter) lines.push(`- 当前过滤套件：${suiteFilter}`)
  lines.push('')
  for (const item of cases) {
    lines.push(`## ${item.id} ${item.title}`, '')
    lines.push(`- ID：${item.id}`)
    lines.push(`- 优先级：${item.priority}`)
    lines.push(`- 类别：${item.category}`)
    lines.push(`- 套件：${item.suites.join('、')}`)
    lines.push(`- 需求：${item.requirements.join('、')}`)
    lines.push(`- 目的：${item.purpose}`)
    lines.push('- 前置条件：')
    for (const text of item.preconditions) lines.push(`  - ${text}`)
    lines.push('- 步骤：')
    item.steps.forEach((text, index) => lines.push(`  ${index + 1}. ${text}`))
    lines.push('- 预期：')
    for (const text of item.expected) lines.push(`  - ${text}`)
    for (const text of item.notes || []) lines.push(`- 备注：${text}`)
    lines.push('')
  }
  return lines.join('\n')
}
