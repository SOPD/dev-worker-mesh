export const WORK_MODES = ['resource', 'workflow-auto', 'workflow-strict']
export const DEFAULT_WORK_MODE = 'resource'
export const SCHEDULING_GUIDANCES = ['declared', 'inferred', 'global']
export const DEFAULT_SCHEDULING_GUIDANCE = 'inferred'
export const WORKFLOW_ACCESS_SCOPES = ['public', 'owner', 'explicit', 'nodes']
export const DEFAULT_WORKFLOW_ACCESS_SCOPE = 'owner'
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const policyError = (code, message) => Object.assign(new Error(message), { code, status: 400 })

export function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

export function normalizeWorkMode(value) {
  return WORK_MODES.includes(value) ? value : DEFAULT_WORK_MODE
}

export function normalizeSchedulingGuidance(value) {
  return SCHEDULING_GUIDANCES.includes(value) ? value : DEFAULT_SCHEDULING_GUIDANCE
}

export function normalizeAccessScope(value) {
  return WORKFLOW_ACCESS_SCOPES.includes(value) ? value : DEFAULT_WORKFLOW_ACCESS_SCOPE
}

export function normalizeNodePolicy(config) {
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  return {
    workMode: normalizeWorkMode(source.workMode),
    allowForward: typeof source.allowForward === 'boolean' ? source.allowForward : true,
    allowExecute: typeof source.allowExecute === 'boolean' ? source.allowExecute : true,
    schedulingGuidance: normalizeSchedulingGuidance(source.schedulingGuidance),
  }
}

export function normalizeTaskControls(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  let targetNodeId = null
  if (source.targetNodeId !== undefined && source.targetNodeId !== null) {
    if (typeof source.targetNodeId !== 'string') throw policyError('TARGET_NODE_ID_INVALID', '目标节点身份无效。')
    const trimmedTarget = source.targetNodeId.trim()
    if (trimmedTarget) {
      if (!isUuid(trimmedTarget)) throw policyError('TARGET_NODE_ID_INVALID', '目标节点身份无效。')
      targetNodeId = trimmedTarget
    }
  }
  let workflowName = null
  if (source.workflowName !== undefined && source.workflowName !== null) {
    if (typeof source.workflowName !== 'string') throw policyError('WORKFLOW_NAME_INVALID', '工作流名称无效。')
    workflowName = source.workflowName.trim()
    if (!workflowName) throw policyError('WORKFLOW_NAME_INVALID', '工作流名称不能为空。')
  }
  return { targetNodeId, workflowName }
}

export function normalizeWorkflowAccess(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const scope = normalizeAccessScope(source.scope)
  if (scope !== 'nodes') return { scope, nodeIds: [] }
  const seen = new Set()
  const nodeIds = []
  for (const item of Array.isArray(source.nodeIds) ? source.nodeIds : []) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (!isUuid(id) || seen.has(id)) continue
    seen.add(id)
    nodeIds.push(id)
  }
  return { scope, nodeIds }
}

export function workflowAllows(access, { callerNodeId, ownerNodeId, explicit } = {}) {
  const normalized = normalizeWorkflowAccess(access)
  const caller = typeof callerNodeId === 'string' ? callerNodeId.trim() : ''
  const owner = typeof ownerNodeId === 'string' ? ownerNodeId.trim() : ''
  if (normalized.scope === 'public') return true
  if (normalized.scope === 'owner') return Boolean(owner) && caller === owner
  if (normalized.scope === 'explicit') return explicit === true
  return Boolean(caller) && normalized.nodeIds.includes(caller)
}

export function filterWorkflowsByAccess(workflows, { callerNodeId, ownerNodeId, explicit } = {}) {
  return (Array.isArray(workflows) ? workflows : []).filter(item => item && typeof item === 'object' && workflowAllows(item.access, { callerNodeId, ownerNodeId, explicit }))
}

export function filterAutoInferenceCandidates(workflows, { callerNodeId, ownerNodeId } = {}) {
  return filterWorkflowsByAccess(workflows, { callerNodeId, ownerNodeId, explicit: false })
}

function publishedEntries(records) {
  if (!records || typeof records !== 'object' || Array.isArray(records)) return []
  return Object.values(records).filter(record => record && record.archived !== true && record.published && typeof record.published === 'object')
}

export function findWorkflowsByPublishedName(records, name) {
  const target = typeof name === 'string' ? name : ''
  if (!target) return []
  return publishedEntries(records).filter(record => record.published.name === target)
}

export function countPublishedNames(records) {
  const counts = new Map()
  for (const record of publishedEntries(records)) {
    const name = typeof record.published.name === 'string' ? record.published.name : ''
    if (!name) continue
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  return counts
}

export function isPublishedNameAvailable(records, name, { excludeId } = {}) {
  return findWorkflowsByPublishedName(records, name).every(record => record.id === excludeId)
}
