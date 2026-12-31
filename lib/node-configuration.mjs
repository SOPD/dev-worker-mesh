import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { hostname, networkInterfaces, platform, release } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { configHash, nowIso, writeJsonAtomic } from './util.mjs'
import { brief, gitAuthEnv, needsWriteVerification, runCommand, scrub, verifiableWriteActions, verifyResourceWrites } from './resource-verification.mjs'
import { countPublishedNames, DEFAULT_SCHEDULING_GUIDANCE, DEFAULT_WORK_MODE, filterAutoInferenceCandidates, filterWorkflowsByAccess, findWorkflowsByPublishedName, normalizeNodePolicy, normalizeWorkflowAccess, workflowAllows } from './access-policy.mjs'
import { normalizeTaskPromptTemplate } from './task-prompt-template.mjs'

export const DEFAULT_PORT = 8657
export const DEFAULT_TOKEN_REF = 'node-access-token'
export const LINK_TOKEN_REF = 'node-link-token'
export const ACTION_DEFINITIONS = {
  read: { label: '读取', risk: 'read' },
  edit_workspace: { label: '修改工作区', risk: 'local-write' },
  commit_local: { label: '本地提交', risk: 'local-write' },
  publish_branch: { label: '推送分支', risk: 'remote-write' },
  propose_change: { label: '提出变更（PR/MR）', risk: 'remote-write' },
  merge_change: { label: '合并变更', risk: 'remote-write' },
  deploy: { label: '部署', risk: 'external' },
  update_work_item: { label: '修改工作事项', risk: 'remote-write' },
}
export const RESOURCE_TYPES = {
  local: { label: '本机文件夹', actions: ['read', 'edit_workspace'], locator: '本机目录的绝对路径' },
  git: { label: 'Git', actions: ['read', 'edit_workspace', 'commit_local', 'publish_branch', 'propose_change', 'merge_change'], locator: 'Git 地址或本机仓库路径' },
  svn: { label: 'SVN', actions: ['read', 'edit_workspace', 'commit_local'], locator: 'SVN 地址或工作副本路径' },
  zentao: { label: '禅道', actions: ['read', 'update_work_item'], locator: '禅道站点地址' },
}

const clone = value => value === undefined ? undefined : structuredClone(value)
const withoutTemplateId = value => { if (!value || typeof value !== 'object') return value; const copy = clone(value); delete copy.templateId; return copy }
const withoutRevision = value => { const copy = clone(value || {}); delete copy.revision; return copy }
const configFingerprint = config => configHash(withoutRevision(config))
const bad = (code, message, status = 400, extra = {}) => Object.assign(new Error(message), { code, status, ...extra })
const asText = (value, max = 200) => String(value ?? '').trim().slice(0, max)
const asStringList = value => [...new Set((Array.isArray(value) ? value : []).map(v => asText(v, 100)).filter(Boolean))]
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const resourceSecretRef = id => `node-resource-${id}`

function defaultNode(rootDir) {
  return {
    revision: 0,
    name: asText(hostname(), 120) || '本机节点',
    description: '',
    host: '127.0.0.1',
    port: DEFAULT_PORT,
    remoteAccess: false,
    accessMode: 'token',
    workMode: DEFAULT_WORK_MODE,
    allowForward: true,
    allowExecute: true,
    schedulingGuidance: DEFAULT_SCHEDULING_GUIDANCE,
    model: { mode: 'inherit', provider: '', model: '', reasoningEffort: '' },
    workspace: { rootDir: resolve(rootDir, 'workspaces'), retentionDays: 7 },
    resources: [],
  }
}

function normalizeScope(scope) {
  const input = scope && typeof scope === 'object' && !Array.isArray(scope) ? scope : {}
  const out = {}
  for (const key of ['branches', 'targetBranches', 'paths', 'projects']) {
    const values = asStringList(input[key])
    if (values.length) out[key] = values
  }
  return out
}

function normalizeGrants(value, resourceId = '') {
  const result = []
  for (const item of Array.isArray(value) ? value : []) {
    const action = asText(item?.action, 60)
    if (!ACTION_DEFINITIONS[action]) continue
    const grant = { action, scope: normalizeScope(item?.scope), ...(item?.required === true ? { required: true } : {}) }
    if (resourceId) grant.resourceId = resourceId
    else if (item?.resourceId) grant.resourceId = asText(item.resourceId, 100)
    result.push(grant)
  }
  return result
}

const FLOW_SUMMARY_MAX_NODES = 4
const FLOW_SUMMARY_LIMIT = 200
const CAPABILITY_RESOURCE_LIMIT = 24
const CAPABILITY_WORKFLOW_LIMIT = 12
const CAPABILITY_NODE_DESCRIPTION_LIMIT = 300
const CAPABILITY_WORKFLOW_DESCRIPTION_LIMIT = 800
const DISCOVERY_WORKFLOW_LIMIT = 200

function summarizeFlow(flow) {
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return ''
  const names = []
  let total = 0
  const queue = [flow]
  while (queue.length) {
    const node = queue.shift()
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue
    total++
    if (names.length < FLOW_SUMMARY_MAX_NODES && node.name) names.push(String(node.name).trim())
    for (const outcome of Array.isArray(node.outcomes) ? node.outcomes : []) {
      if (outcome && typeof outcome === 'object') queue.push(outcome.next)
    }
  }
  if (!total) return ''
  const shown = names.join(' → ')
  const suffix = total > names.length ? `…（共 ${total} 节点）` : total > 1 ? `（共 ${total} 节点）` : ''
  return (shown + suffix).slice(0, FLOW_SUMMARY_LIMIT)
}
const FLOW_MAX_DEPTH = 32
const FLOW_NAME_MAX = 160
const FLOW_TASK_MAX = 20000
const FLOW_LABEL_MAX = 160

function normalizeFlowOutcome(value, depth) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return {
    label: asText(value.label, FLOW_LABEL_MAX),
    next: normalizeFlowDefinition(value.next, depth + 1),
    newSession: value.newSession === true,
  }
}

export function normalizeFlowDefinition(value, depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (depth > FLOW_MAX_DEPTH) return null
  const outcomes = []
  for (const item of Array.isArray(value.outcomes) ? value.outcomes : []) {
    const outcome = normalizeFlowOutcome(item, depth)
    if (outcome) outcomes.push(outcome)
  }
  return {
    name: asText(value.name, FLOW_NAME_MAX),
    task: asText(value.task, FLOW_TASK_MAX),
    outcomes,
  }
}

const CREDENTIAL_FIELD_NAMES = new Set(['credential', 'credentialref', 'token', 'accesstoken', 'password', 'passwd', 'secret', 'clientsecret', 'apikey', 'privatekey', 'authtoken', 'bearertoken', 'sessioncookie', 'apitoken', 'securitytoken'])

function proposalHasCredentialField(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const has = entry => Object.keys(entry).some(key => CREDENTIAL_FIELD_NAMES.has(key.toLowerCase().replace(/[_-]/g, '')))
  if (has(value)) return true
  return Boolean(value.auth) && typeof value.auth === 'object' && !Array.isArray(value.auth) && has(value.auth)
}

function normalizeResourceProposal(value, seen) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (proposalHasCredentialField(value)) return null
  const rawKey = String(value.key ?? '').trim()
  const key = rawKey.slice(0, 60)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(key) || rawKey !== key || seen.has(key)) return null
  const kind = RESOURCE_TYPES[value.kind] ? value.kind : null
  if (!kind) return null
  const locator = asText(value.locator, 2000)
  if (!locator) return null
  if (kind === 'local' && !isAbsolute(locator)) return null
  const supported = new Set(RESOURCE_TYPES[kind].actions)
  const ceiling = []
  for (const grant of normalizeGrants(value.ceiling)) {
    if (!supported.has(grant.action) || ceiling.some(item => item.action === grant.action)) continue
    ceiling.push({ action: grant.action, scope: grant.scope })
  }
  const auth = value.auth && typeof value.auth === 'object' && !Array.isArray(value.auth) ? value.auth : {}
  const method = ['none', 'token', 'basic'].includes(auth.method) ? auth.method : 'none'
  return { key, name: asText(value.name, 120) || RESOURCE_TYPES[kind].label, kind, locator, auth: { method, username: asText(auth.username, 120) }, ceiling }
}

function materializeResourceProposals(proposalsInput, existingIds) {
  const seen = new Set(existingIds)
  const takenIds = new Set(existingIds)
  const newResources = []
  const keyToId = new Map()
  for (const item of Array.isArray(proposalsInput) ? proposalsInput : []) {
    const proposal = normalizeResourceProposal(item, seen)
    if (!proposal) continue
    seen.add(proposal.key)
    let id = `resource-${randomUUID()}`
    while (takenIds.has(id)) id = `resource-${randomUUID()}`
    takenIds.add(id)
    newResources.push({ id, name: proposal.name, kind: proposal.kind, locator: proposal.locator, auth: { method: proposal.auth.method, username: proposal.auth.username }, ceiling: proposal.ceiling.map(grant => ({ action: grant.action, scope: { ...grant.scope } })) })
    keyToId.set(proposal.key, id)
  }
  return { newResources, keyToId }
}

export function scopeCovers(limit, requested) {
  const a = normalizeScope(limit); const b = normalizeScope(requested)
  const covered = (allowed, asked) => allowed.includes(asked) || (asked.includes('*') ? allowed.includes(asked) : allowed.some(pattern => {
    if (!pattern.includes('*')) return false
    const expression = new RegExp('^' + pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
    return expression.test(asked)
  }))
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const allowed = a[key] || []; const asked = b[key] || []
    if (!allowed.length) continue
    if (!asked.length || asked.some(value => !covered(allowed, value))) return false
  }
  return true
}

export function normalizeNodeConfig(input = {}, previous = null) {
  const base = previous ? clone(previous) : defaultNode(process.cwd())
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const merged = { ...base, ...source }
  const policy = normalizeNodePolicy(merged)
  const model = merged.model && typeof merged.model === 'object' ? merged.model : {}
  const workspace = merged.workspace && typeof merged.workspace === 'object' ? merged.workspace : {}
  const workspaceRoot = asText(workspace.rootDir, 1000)
  const seen = new Set()
  const resources = (Array.isArray(merged.resources) ? merged.resources : []).map(item => {
    let id = asText(item?.id, 100) || `resource-${randomUUID()}`
    if (seen.has(id)) id = `resource-${randomUUID()}`
    seen.add(id)
    const kind = RESOURCE_TYPES[item?.kind] ? item.kind : 'local'
    const supported = new Set(RESOURCE_TYPES[kind].actions)
    const ceiling = normalizeGrants(item?.ceiling, id).filter(g => supported.has(g.action))
    const auth = item?.auth && typeof item.auth === 'object' ? item.auth : {}
    const method = ['none', 'token', 'basic'].includes(auth.method) ? auth.method : 'none'
    return {
      id, name: asText(item?.name, 120) || RESOURCE_TYPES[kind].label, kind,
      locator: asText(item?.locator, 2000),
      auth: { method, username: method === 'basic' ? asText(auth.username, 120) : '', credentialRef: method === 'none' ? '' : resourceSecretRef(id) },
      ceiling,
    }
  })
  return {
    revision: Number.isInteger(source.revision) ? source.revision : Number(base.revision) || 0,
    name: asText(merged.name, 120) || '本机节点',
    description: asText(merged.description, 1000),
    host: asText(merged.host, 120) || '127.0.0.1',
    port: Number(merged.port),
    remoteAccess: merged.remoteAccess === true,
    accessMode: 'token',
    workMode: policy.workMode,
    allowForward: policy.allowForward,
    allowExecute: policy.allowExecute,
    schedulingGuidance: policy.schedulingGuidance,
    model: {
      mode: model.mode === 'fixed' ? 'fixed' : 'inherit',
      provider: asText(model.provider, 120),
      model: asText(model.model, 200),
      reasoningEffort: asText(model.reasoningEffort, 80),
    },
    workspace: { rootDir: workspaceRoot && isAbsolute(workspaceRoot) ? resolve(workspaceRoot) : base.workspace?.rootDir || resolve(process.cwd(), 'workspaces'), retentionDays: Math.max(1, Math.min(3650, Number(workspace.retentionDays) || 7)) },
    resources,
  }
}

function structuralNodeErrors(config) {
  const errors = []
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) errors.push('端口必须是 1 到 65535 的整数')
  if (!config.host) errors.push('监听地址不能为空')
  if (config.remoteAccess) {
    if (config.host === '127.0.0.1' || config.host === '::1') errors.push('开启网络访问时监听地址不能只是回环地址')
    else if (config.host === '0.0.0.0' || config.host === '::') {}
  }
  if (config.model.mode === 'fixed' && (!config.model.provider || !config.model.model)) errors.push('固定模型需要 provider 和 model')
  for (const resource of config.resources) {
    if (!resource.locator) errors.push(`资源“${resource.name}”缺少地址`)
    if (resource.kind === 'local' && resource.locator && !isAbsolute(resource.locator)) errors.push(`资源“${resource.name}”的本机目录必须是绝对路径`)
  }
  return errors
}

function publicNode(config, observed, extra = {}) {
  const safe = clone(config || {})
  delete safe.token
  for (const resource of Array.isArray(safe.resources) ? safe.resources : []) delete resource?.auth?.credentialRef
  return { ...safe, observed, ...extra }
}

function trimChecks(checks) {
  const entries = Object.entries(checks?.byRevision || {}).sort((a, b) => Number(b[0]) - Number(a[0]))
  const byRevision = Object.fromEntries(entries.slice(0, 12))
  const contentEntries = Object.entries(checks?.byContent || {})
    .filter(([, check]) => check && typeof check === 'object' && check.checkedAt)
    .sort((a, b) => String(b[1].checkedAt).localeCompare(String(a[1].checkedAt)))
  return { byRevision, byContent: Object.fromEntries(contentEntries.slice(0, 12)) }
}

function redactCheck(result) {
  const text = JSON.stringify(result ?? {})
  if (/glpat-|private[-_ ]?token|bearers+[a-z0-9._-]+/i.test(text)) {
    return { ...result, message: '检查返回了疑似凭据文本，已隐藏详细内容。' }
  }
  return result
}
const WRITE_VERIFICATION_CONFIRM_MESSAGE = '节点自检将真实执行写入动作验证：本次检查范围内的资源上限声明了“修改工作区”或“本地提交”。验证会在节点数据目录的 verification 临时目录中真实克隆或检出资源、写入探测文件并创建本地提交；SVN 提交会进入仓库历史，可能产生不可回滚的提交与变更。验证完成后会尽力回滚与清理；无法回滚时会报告残留位置，需要用户手动处理。确认执行请传入 confirmWriteActions=true。'

function requireWriteConfirmation(resources, options) {
  if (options?.confirmWriteActions === true) return
  if ((resources || []).some(resource => needsWriteVerification(resource))) throw bad('WRITE_VERIFICATION_CONFIRM_REQUIRED', WRITE_VERIFICATION_CONFIRM_MESSAGE, 409)
}

function verificationWarningItems(resource, check) {
  const verification = check?.verification
  if (!verification) return []
  const items = []
  for (const action of verification.actions || []) {
    if (!action.ok) items.push({ severity: 'warning', blocking: false, code: 'WRITE_VERIFICATION_FAILED', resourceId: resource.id, message: `资源“${resource.name}”的“${ACTION_DEFINITIONS[action.action]?.label || action.action}”写入验证失败：${action.message}` })
  }
  const rollback = verification.rollback
  const manualItems = (rollback?.items || []).filter(item => item.manualActionRequired || item.status === 'failed')
  if (manualItems.length || rollback?.status === 'failed') {
    const locations = manualItems.map(item => item.location).filter(Boolean).join('；')
    items.push({ severity: 'warning', blocking: false, code: 'WRITE_VERIFICATION_ROLLBACK_REQUIRED', resourceId: resource.id, message: `资源“${resource.name}”的写入验证回滚或清理需要手动处理：${rollback?.summary || ''}${locations ? `；残留位置：${locations}` : ''}；请按说明手动处理。` })
  } else if (rollback?.status === 'residue') {
    items.push({ severity: 'warning', blocking: false, code: 'WRITE_VERIFICATION_RESIDUE', resourceId: resource.id, message: `资源“${resource.name}”的写入验证残留：${rollback?.summary || ''}` })
  }
  return items
}

function portIsAvailable({ host, port }) {
  return new Promise(resolveCheck => {
    const server = createServer()
    let settled = false
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer); resolveCheck(value) }
    const timer = setTimeout(() => { try { server.close() } catch {} finish(false) }, 1500)
    server.once('error', () => finish(false))
    server.listen(port, host, () => server.close(() => finish(true)))
  })
}

export class NodeConfiguration {
  constructor({ rootDir, nodeId = '', secretStore = null, modelCatalog = null, modelProbe = null, portProbe = null, workflowComposer = null, fetchImpl = globalThis.fetch, logger = console, onApplied = null, commandRunner = null } = {}) {
    if (!rootDir) throw new Error('NodeConfiguration 需要 rootDir')
    this.rootDir = resolve(rootDir); this.nodeId = nodeId; this.secretStore = secretStore
    this.modelCatalog = modelCatalog; this.modelProbe = modelProbe; this.portProbe = portProbe; this.workflowComposer = workflowComposer; this.fetchImpl = fetchImpl
    this.logger = logger; this.onApplied = onApplied
    this.listenerStatus = null
    this.runCommand = typeof commandRunner === 'function' ? commandRunner : runCommand
    this.file = join(this.rootDir, 'configuration.json')
    this.state = null
  }

  async init() {
    await mkdir(this.rootDir, { recursive: true })
    let saved = null; try { saved = JSON.parse(await readFile(this.file, 'utf8')) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (saved?.schemaVersion !== 1) saved = null
    const desired = normalizeNodeConfig(saved?.node?.desired || defaultNode(this.rootDir))
    const applied = normalizeNodeConfig(saved?.node?.applied || desired, desired)
    this.state = { schemaVersion: 1, node: { desired, applied, appliedAt: saved?.node?.appliedAt || null, secretRevisions: saved?.node?.secretRevisions || {}, checks: trimChecks(saved?.node?.checks) }, workflows: { records: saved?.workflows?.records || {}, checks: saved?.workflows?.checks || {}, nextRevision: saved?.workflows?.nextRevision || 1 } }
    if (!saved) this.state.node.applied = normalizeNodeConfig(this.state.node.desired)
    if (!(await this.secretStore?.get?.(DEFAULT_TOKEN_REF).catch(() => undefined))) {
      try { if (this.secretStore?.set) await this.secretStore.set(DEFAULT_TOKEN_REF, randomBytes(32).toString('base64url')) }
      catch (error) { this.logger.warn?.('[dsh-dev-worker-mesh] 暂时不能保存访问口令：' + String(error?.message || error)) }
    }
    if (!(await this.secretStore?.get?.(LINK_TOKEN_REF).catch(() => undefined))) {
      try { if (this.secretStore?.set) await this.secretStore.set(LINK_TOKEN_REF, randomBytes(32).toString('base64url')) }
      catch (error) { this.logger.warn?.('[dsh-dev-worker-mesh] 暂时不能保存节点互联口令：' + String(error?.message || error)) }
    }
    await this.persist()
    return this
  }

  async persist() { await writeJsonAtomic(this.file, this.state) }

  async observedFacts() {
    const urls = []
    for (const entries of Object.values(networkInterfaces())) for (const item of entries || []) if (item.family === 'IPv4' && !item.internal) urls.push(item.address)
    return { hostname: hostname(), platform: platform(), release: release(), addresses: [...new Set(urls)], discoveredAt: nowIso() }
  }

  checkState(revision = this.state.node.applied.revision) { return this.state.node.checks?.byRevision?.[String(revision)] || null }

  contentCheck(config) {
    const fingerprint = configFingerprint(config)
    const stored = this.state.node.checks?.byContent?.[fingerprint]
    if (stored && this.secretsMatchCheck(stored)) return stored
    const revisionCheck = config.revision === undefined ? null : this.checkState(config.revision)
    return revisionCheck && revisionCheck.contentHash === fingerprint && this.secretsMatchCheck(revisionCheck) ? revisionCheck : null
  }

  secretsMatchCheck(check) {
    for (const [resourceId, entry] of Object.entries(check?.resources || {})) {
      if (Number(entry?.secretRevision || 0) !== Number(this.state.node.secretRevisions?.[resourceId] || 0)) return false
    }
    return true
  }

  recordAuthoritativeCheck(check) {
    const byRevision = { ...(this.state.node.checks?.byRevision || {}) }
    const byContent = { ...(this.state.node.checks?.byContent || {}) }
    byRevision[String(check.revision)] = check
    if (check.contentHash) byContent[check.contentHash] = check
    this.state.node.checks = trimChecks({ byRevision, byContent })
  }

  recordContentCheck(check) {
    if (!check.contentHash) return
    const byContent = { ...(this.state.node.checks?.byContent || {}) }
    byContent[check.contentHash] = check
    this.state.node.checks = trimChecks({ byRevision: this.state.node.checks?.byRevision, byContent })
  }

  resourceCheck(revision, resourceId) { return this.checkState(revision)?.resources?.[resourceId] || null }

  currentContext() {
    const applied = this.state.node.applied; const check = this.checkState(applied.revision)
    return configHash({
      nodeRevision: applied.revision,
      node: check ? { ok: check.ok, canStart: check.canStart, bindingUsable: check.model?.bindingUsable === true } : null,
      resources: applied.resources.map(resource => ({ id: resource.id, check: this.resourceCheck(applied.revision, resource.id), secretRevision: this.state.node.secretRevisions?.[resource.id] || 0 })),
    })
  }

  async nodeView() {
    const check = this.contentCheck(this.state.node.desired)
    const appliedCheck = this.checkState(this.state.node.applied.revision)
    let catalog = { defaultSelection: null, models: [] }
    if (this.modelCatalog) { try { catalog = await this.modelCatalog() } catch (error) { catalog = { defaultSelection: null, models: [], error: String(error?.message || error) } } }
    return {
      desired: publicNode(this.state.node.desired),
      applied: publicNode(this.state.node.applied),
      nodeId: this.nodeId, appliedAt: this.state.node.appliedAt, observed: await this.observedFacts(),
      check: check ? redactCheck(check) : null,
      appliedCheck: appliedCheck ? redactCheck(appliedCheck) : null,
      status: this.nodeStatus(), listener: this.listenerStatus, modelCatalog: catalog,
      actions: ACTION_DEFINITIONS, resourceTypes: RESOURCE_TYPES,
      tokenConfigured: Boolean(await this.secretStore?.get?.(DEFAULT_TOKEN_REF).catch(() => undefined)),
      linkTokenConfigured: Boolean(await this.secretStore?.get?.(LINK_TOKEN_REF).catch(() => undefined)),
      resourceSecrets: await this.resourceSecretStates(),
    }
  }

  selfCheckCompleted() {
    const check = this.checkState(this.state.node.applied.revision)
    return Boolean(check && check.ok === true && check.canStart === true)
  }

  nodeStatus() {
    const applied = this.state.node.applied; const check = this.checkState(applied.revision)
    if (this.listenerStatus?.running === false) return { state: 'blocked', ready: false, canStart: false, message: '节点监听未启动：' + (this.listenerStatus.error || '端口或地址不可用') }
    if (!check) return { state: 'unchecked', ready: true, canStart: true, message: '当前生效配置尚未自检；自检只是可选提示，不影响节点接收与执行任务。' }
    if (!check.ok || check.canStart === false) {
      const hint = check.items?.find(i => i.code === 'MODEL_BINDING_UNAVAILABLE')?.message || check.items?.find(i => i.blocking)?.message || check.items?.find(i => i.severity === 'error')?.message || '自检发现问题。'
      return { state: 'degraded', ready: true, canStart: true, message: `${hint}；自检只是提示，不影响节点接收与执行任务。` }
    }
    return { state: 'ready', ready: true, canStart: true, message: '节点自检通过。' }
  }

  async saveDesired(input = {}, { expectedRevision } = {}) {
    const current = this.state.node.desired
    if (expectedRevision !== undefined && Number(expectedRevision) !== current.revision) throw bad('CONFIG_CONFLICT', '配置已被其他操作更新，请重新载入后再保存。', 409)
    const next = normalizeNodeConfig({ ...input, revision: current.revision + 1 }, { ...current, revision: current.revision + 1 })
    next.revision = current.revision + 1
    const errors = structuralNodeErrors(next)
    if (errors.length) throw bad('CONFIG_INVALID', errors.join('；'), 400)
    this.state.node.desired = next
    await this.persist()
    return this.nodeView()
  }

  async storedResourceSecret(ref) {
    if (!ref || !this.secretStore?.get) return undefined
    try {
      const value = await this.secretStore.get(ref)
      return typeof value === 'string' && value.trim() ? value : undefined
    } catch { return undefined }
  }

  async resourceSecretStates() {
    const states = {}
    for (const resource of this.state.node.desired.resources) {
      const configured = resource.auth.method !== 'none' && Boolean(await this.storedResourceSecret(resourceSecretRef(resource.id)))
      states[resource.id] = { configured, revision: Number(this.state.node.secretRevisions?.[resource.id] || 0) }
    }
    return states
  }

  async rotateAccessToken() {
    if (!this.secretStore?.set) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能保存访问口令。', 503)
    const token = randomBytes(32).toString('base64url')
    await this.secretStore.set(DEFAULT_TOKEN_REF, token)
    return { token }
  }

  async getLinkToken() { return this.secretStore?.get?.(LINK_TOKEN_REF).catch(() => undefined) }

  async rotateLinkToken() {
    if (!this.secretStore?.set) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能保存节点互联口令。', 503)
    const token = randomBytes(32).toString('base64url')
    await this.secretStore.set(LINK_TOKEN_REF, token)
    return { token }
  }

  async checkNode(options = {}) {
    const candidate = options.config && typeof options.config === 'object' && !Array.isArray(options.config) ? normalizeNodeConfig(options.config, this.state.node.desired) : null
    const config = candidate || this.state.node.desired
    requireWriteConfirmation(config.resources, options)
    const revision = config.revision
    const contentHash = configFingerprint(config)
    const authoritative = !candidate || contentHash === configFingerprint(this.state.node.desired)
    const items = []
    const structural = structuralNodeErrors(config)
    for (const message of structural) items.push({ severity: 'error', blocking: true, code: 'CONFIG_INVALID', message })
    const applied = this.state.node.applied
    if (config.host !== applied.host || config.port !== applied.port) {
      try {
        const available = this.portProbe ? await this.portProbe({ host: config.host, port: config.port }) : await portIsAvailable({ host: config.host, port: config.port })
        if (!available) items.push({ severity: 'error', blocking: true, code: 'PORT_UNAVAILABLE', message: `监听地址 ${config.host}:${config.port} 不可用；请检查端口占用或监听权限。` })
      } catch (error) { items.push({ severity: 'error', blocking: true, code: 'PORT_UNAVAILABLE', message: `无法检查监听地址：${error?.message || error}` }) }
    }
    let token = await this.secretStore?.get?.(DEFAULT_TOKEN_REF).catch(() => undefined)
    if (!token && this.secretStore?.set) {
      try { token = randomBytes(32).toString('base64url'); await this.secretStore.set(DEFAULT_TOKEN_REF, token); items.push({ severity: 'info', blocking: false, code: 'ACCESS_TOKEN_GENERATED', message: '缺少访问口令，检查时已安全生成。' }) }
      catch { token = undefined }
    }
    if (!token) items.push({ severity: 'error', blocking: true, code: 'ACCESS_TOKEN_MISSING', message: '尚未保存访问口令，不能安全开启节点服务。' })
    try { await mkdir(config.workspace.rootDir, { recursive: true }); const s = await stat(config.workspace.rootDir); if (!s.isDirectory()) throw new Error('not directory') }
    catch (error) { items.push({ severity: 'error', blocking: true, code: 'WORKSPACE_UNAVAILABLE', message: `工作区根目录不可用：${error?.message || error}` }) }
    const resourceChecks = {}
    for (const resource of config.resources) {
      const result = await this.performResourceCheck(resource, config, revision)
      resourceChecks[resource.id] = result
      if (result.status === 'blocked') items.push({ severity: 'error', blocking: false, code: 'RESOURCE_UNAVAILABLE', message: `资源“${resource.name}”不可用：${result.message}`, resourceId: resource.id })
      items.push(...verificationWarningItems(resource, result))
    }
    const model = await this.performModelCheck(config.model)
    if (model.error) { items.push({ severity: 'error', blocking: true, code: 'MODEL_UNAVAILABLE', message: model.error }) }
    if (model.bindingError) items.push({ severity: 'error', blocking: Boolean(model.startBlocked), code: 'MODEL_BINDING_UNAVAILABLE', message: model.bindingError })
    if (model.fallback) items.push({ severity: 'info', blocking: false, code: 'MODEL_DEFAULT_AVAILABLE', message: '指定模型不可用，但 DSH 默认模型可以访问；这只用于诊断，不会替换指定模型。' })
    const blocking = items.some(item => item.blocking)
    const check = { revision, contentHash, checkedAt: nowIso(), ok: !blocking && !model.bindingError && !items.some(item => item.severity === 'error'), canStart: !blocking && model.startAllowed, items, model, resources: resourceChecks }
    if (authoritative) this.recordAuthoritativeCheck(check); else this.recordContentCheck(check)
    await this.persist(); return clone(check)
  }

  async performModelCheck(binding) {
    let catalog = { defaultSelection: null, models: [] }
    if (this.modelCatalog) { try { catalog = await this.modelCatalog() } catch (error) { return { error: `无法读取 DSH 模型配置：${error?.message || error}`, startAllowed: false, startBlocked: true, bindingUsable: false } } }
    const defaultSelection = catalog.defaultSelection || null
    const chosen = binding.mode === 'inherit' ? defaultSelection : { provider: binding.provider, model: binding.model, ...(binding.reasoningEffort ? { reasoningEffort: binding.reasoningEffort } : {}) }
    const base = { mode: binding.mode, configured: chosen || null, default: defaultSelection || null, bindingUsable: false, startAllowed: false }
    if (!chosen?.provider || !chosen?.model) return { ...base, error: binding.mode === 'inherit' ? 'DSH 当前没有可继承的默认模型。' : '尚未指定 provider 和 model。', startBlocked: true }
    let chosenResult
    try { chosenResult = this.modelProbe ? await this.modelProbe(chosen) : { ok: true, structural: true } } catch (error) { chosenResult = { ok: false, message: String(error?.message || error) } }
    if (chosenResult?.ok) return { ...base, bindingUsable: true, startAllowed: true, chosen: { ...chosen, ok: true }, error: null }
    if (binding.mode === 'inherit') return { ...base, chosen: { ...chosen, ok: false }, error: `继承的模型不可用：${chosenResult?.message || chosenResult?.error || '无法访问'}`, startBlocked: true }
    let fallback = null
    if (defaultSelection?.provider && defaultSelection?.model) {
      try { fallback = { ...defaultSelection, ...(this.modelProbe ? await this.modelProbe(defaultSelection) : { ok: true, structural: true }) } } catch (error) { fallback = { ...defaultSelection, ok: false, message: String(error?.message || error) } }
    }
    return { ...base, chosen: { ...chosen, ok: false, message: chosenResult?.message || '' }, fallback, bindingError: `当前绑定的模型不可用：${chosenResult?.message || chosenResult?.error || '无法访问'}`, error: !fallback?.ok ? '没有可访问的模型，任务执行时的模型调用会失败。' : null, startAllowed: fallback?.ok === true, startBlocked: !fallback?.ok }
  }

  async performResourceCheck(resource, config, revision) {
    const checkedAt = nowIso(); let result
    try { result = await this.checkAdapter(resource, config) } catch (error) { result = { status: 'blocked', message: String(error?.message || error), provenActions: [], facts: [] } }
    const check = { revision, resourceId: resource.id, checkedAt, hash: configHash(resource), secretRevision: Number(this.state.node.secretRevisions?.[resource.id] || 0), provenActions: [...new Set(result.provenActions || [])], status: result.status === 'ok' ? 'ok' : 'blocked', message: result.message || '', facts: result.facts || [] }
    if (check.status === 'ok' && needsWriteVerification(resource)) {
      const secret = resource.auth.method === 'none' ? '' : await this.secretStore?.get?.(resource.auth.credentialRef).catch(() => undefined)
      const verification = await verifyResourceWrites({ resource, secret: secret || '', rootDir: this.rootDir, run: this.runCommand })
      if (verification) {
        check.verification = { actions: verification.actions, rollback: verification.rollback }
        check.provenActions = [...new Set([...check.provenActions, ...verification.provenActions])]
        check.facts = [...check.facts, ...(verification.facts || [])]
      }
    }
    return redactCheck(check)
  }

  async checkAdapter(resource, config) {
    const secret = resource.auth.method === 'none' ? '' : await this.secretStore?.get?.(resource.auth.credentialRef).catch(() => undefined)
    if (resource.auth.method !== 'none' && !secret) return { status: 'blocked', message: '尚未保存登录凭据。', provenActions: [], facts: [] }
    if (!resource.locator) return { status: 'blocked', message: '资源地址为空。', provenActions: [], facts: [] }
    if (resource.kind === 'local') {
      const info = await stat(resource.locator).catch(() => null)
      if (!info?.isDirectory()) return { status: 'blocked', message: '本机文件夹不存在或不是目录。', provenActions: [], facts: [] }
      return { status: 'ok', message: '可以读取该目录；写入能力仍需实际隔离和执行证明。', provenActions: ['read'], facts: ['目录可读取'] }
    }
    if (resource.kind === 'git') {
      const env = gitAuthEnv(resource, secret)
      const result = await this.runCommand('git', ['ls-remote', '--heads', resource.locator], { env })
      if (!result.ok) {
        if (/Authentication|could not read Username|401|403/.test(result.stderr)) {
          const message = resource.auth.method === 'none'
            ? '该 Git 仓库要求登录后才能读取；当前登录方式为“无需登录”，本次检查未携带资源凭据。请把登录方式改为访问令牌或用户名与口令，填写凭据并保存后重新检查。'
            : '仓库拒绝了已保存的登录凭据，或该身份不能读取仓库；请确认凭据权限后重新保存凭据并重新检查。'
          return { status: 'blocked', message, provenActions: [], facts: [] }
        }
        const firstLine = brief(result.stderr || result.stdout, secret)
        const encodedHeader = secret ? Buffer.from(`${resource.auth.username || 'oauth2'}:${secret}`).toString('base64') : ''
        return { status: 'blocked', message: `Git 读取失败：${encodedHeader ? scrub(firstLine, encodedHeader) : firstLine}`, provenActions: [], facts: [] }
      }
      return { status: 'ok', message: '已读取远端引用；推送和合并没有实际执行，不能视为已验证。', provenActions: ['read'], facts: ['git ls-remote 成功'] }
    }
    if (resource.kind === 'svn') {
      const args = ['info', '--non-interactive', resource.locator]
      if (resource.auth.method !== 'none' && resource.auth.username) args.splice(1, 0, '--username', resource.auth.username)
      if (resource.auth.method !== 'none') args.splice(1, 0, '--password-from-stdin')
      const result = await this.runCommand('svn', args, { input: secret || undefined })
      if (!result.ok) return { status: 'blocked', message: /E170001|Authorization failed/i.test(result.stderr) ? 'SVN 认证失败。' : `SVN 检查失败：${(result.stderr || result.stdout || 'svn 不可用').split('\n')[0].slice(0, 240)}`, provenActions: [], facts: [] }
      return { status: 'ok', message: '已读取 SVN 信息；提交能力没有实际执行。', provenActions: ['read'], facts: ['svn info 成功'] }
    }
    if (resource.kind === 'zentao') {
      const url = new URL(resource.locator); if (!/^https?:$/.test(url.protocol)) throw new Error('禅道地址必须是 HTTP(S)')
      const headers = { accept: 'application/json' }; if (resource.auth.method === 'token') headers.token = secret; else if (resource.auth.method === 'basic') headers.authorization = `Basic ${Buffer.from(`${resource.auth.username || ''}:${secret}`).toString('base64')}`
      const response = await this.fetchImpl(url.toString(), { method: 'GET', headers, signal: AbortSignal.timeout(15000) })
      if (response.status === 401 || response.status === 403) return { status: 'blocked', message: '禅道认证失败或没有访问权限。', provenActions: [], facts: [] }
      if (!response.ok) return { status: 'blocked', message: `禅道返回 HTTP ${response.status}。`, provenActions: [], facts: [] }
      return { status: 'ok', message: '禅道地址可以访问；读取和写入业务接口仍须按具体适配器验证。', provenActions: [], facts: [`HTTP ${response.status}`] }
    }
    return { status: 'blocked', message: '该资源类型没有可用检查器。', provenActions: [], facts: [] }
  }

  async checkResource(resourceId, options = {}) {
    const applied = this.state.node.applied; const resource = applied.resources.find(r => r.id === resourceId)
    if (!resource) throw bad('RESOURCE_NOT_FOUND', '生效配置中没有这个资源，请先应用节点配置。', 404)
    requireWriteConfirmation([resource], options)
    const revision = applied.revision; const current = this.checkState(revision) || { revision, items: [], model: {}, resources: {} }
    const result = await this.performResourceCheck(resource, applied, revision)
    current.resources = { ...(current.resources || {}), [resource.id]: result }
    this.recordAuthoritativeCheck(current); await this.persist()
    return clone(result)
  }

  async apply({ expectedRevision } = {}) {
    const desired = this.state.node.desired
    if (expectedRevision !== undefined && Number(expectedRevision) !== desired.revision) throw bad('CONFIG_CONFLICT', '配置已被其他操作更新，请重新载入后再应用。', 409)
    const previous = this.state.node.applied; const previousAt = this.state.node.appliedAt
    this.state.node.applied = clone(desired); this.state.node.appliedAt = nowIso(); await this.persist()
    try { if (this.onApplied) await this.onApplied(clone(desired)) }
    catch (error) {
      this.state.node.applied = previous; this.state.node.appliedAt = previousAt; await this.persist()
      throw bad('NODE_APPLY_FAILED', `配置未能生效，已保留原配置：${error?.message || error}`, 409)
    }
    return { ...(await this.nodeView()), applied: publicNode(this.state.node.applied) }
  }

  parseResourceSecretsInput(resourceSecrets, resources) {
    if (resourceSecrets === undefined || resourceSecrets === null) return new Map()
    if (typeof resourceSecrets !== 'object' || Array.isArray(resourceSecrets)) throw bad('RESOURCE_SECRETS_INVALID', '资源凭据必须是资源编号到新凭据的对象。', 400)
    const known = new Map(resources.map(resource => [resource.id, resource]))
    const provided = new Map()
    for (const [resourceId, value] of Object.entries(resourceSecrets)) {
      if (value === undefined) continue
      const resource = known.get(resourceId)
      if (typeof value !== 'string') throw bad('RESOURCE_SECRETS_INVALID', `资源“${resource?.name || resourceId}”的凭据必须是文本。`, 400, { resourceId })
      const trimmed = value.trim()
      if (!trimmed) continue
      if (!resource) throw bad('RESOURCE_SECRETS_INVALID', '资源凭据包含不在配置中的资源编号。', 400)
      if (resource.auth.method === 'none') throw bad('RESOURCE_SECRETS_INVALID', `资源“${resource.name}”选择的是无需登录，没有需要保存的凭据。`, 400, { resourceId })
      provided.set(resourceId, trimmed)
    }
    return provided
  }

  async planResourceSecretOperations(current, next, resourceSecrets) {
    const provided = this.parseResourceSecretsInput(resourceSecrets, next.resources)
    const previousById = new Map(current.resources.map(resource => [resource.id, resource]))
    const nextIds = new Set(next.resources.map(resource => resource.id))
    const operations = []
    const secretRevisions = { ...(this.state.node.secretRevisions || {}) }
    const bump = resourceId => { secretRevisions[resourceId] = Number(secretRevisions[resourceId] || 0) + 1 }
    for (const resource of next.resources) {
      const ref = resourceSecretRef(resource.id)
      const stored = await this.storedResourceSecret(ref)
      const supplied = provided.get(resource.id)
      if (resource.auth.method === 'none') {
        if (stored) { operations.push({ ref, action: 'remove', previous: stored }); bump(resource.id) }
        continue
      }
      if (supplied !== undefined) {
        if (stored !== supplied) { operations.push({ ref, action: 'set', value: supplied, previous: stored }); bump(resource.id) }
        continue
      }
      const previous = previousById.get(resource.id)
      if (previous && previous.auth.method === resource.auth.method && stored) continue
      throw bad('SECRET_REQUIRED', `资源“${resource.name}”需要填写登录凭据；新资源保存或更换登录方式时必须重新填写凭据。`, 400, { resourceId: resource.id })
    }
    for (const resource of current.resources) {
      if (nextIds.has(resource.id)) continue
      const ref = resourceSecretRef(resource.id)
      const stored = await this.storedResourceSecret(ref)
      if (stored) { operations.push({ ref, action: 'remove', previous: stored }); bump(resource.id) }
    }
    if (operations.some(operation => operation.action === 'set') && !this.secretStore?.set) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能安全保存凭据。', 503)
    if (operations.some(operation => operation.action === 'remove') && !this.secretStore?.remove) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能移除旧凭据。', 503)
    return { operations, secretRevisions }
  }

  async runResourceSecretOperations(operations, secretRevisions) {
    const done = []
    try {
      for (const operation of operations) {
        if (operation.action === 'set') await this.secretStore.set(operation.ref, operation.value)
        else await this.secretStore.remove(operation.ref)
        done.push(operation)
      }
    } catch (error) {
      for (const operation of [...done].reverse()) {
        try {
          if (operation.previous === undefined) await this.secretStore.remove(operation.ref)
          else await this.secretStore.set(operation.ref, operation.previous)
        } catch {}
      }
      throw bad('SECRET_STORE_UNAVAILABLE', '凭据保存失败，配置未发生任何变化，请重试。', 503, { cause: error })
    }
    if (operations.length) this.state.node.secretRevisions = secretRevisions
  }

  async confirmConfig({ config, expectedRevision, resourceSecrets } = {}) {
    const current = this.state.node.desired
    if (expectedRevision !== undefined && Number(expectedRevision) !== current.revision) throw bad('CONFIG_CONFLICT', '配置已被其他操作更新，请重新载入后重试。', 409)
    const next = normalizeNodeConfig({ ...config, revision: current.revision + 1 }, { ...current, revision: current.revision + 1 })
    next.revision = current.revision + 1
    const errors = structuralNodeErrors(next)
    if (errors.length) throw bad('CONFIG_INVALID', errors.join('；'), 400)
    const { operations, secretRevisions } = await this.planResourceSecretOperations(current, next, resourceSecrets)
    await this.runResourceSecretOperations(operations, secretRevisions)
    this.state.node.desired = next
    const matched = this.contentCheck(next)
    if (matched) this.recordAuthoritativeCheck({ ...clone(matched), revision: next.revision })
    await this.persist()
    return this.apply({ expectedRevision: next.revision })
  }

  async isLocalRequestAllowed(req) {
    if (req?.headers?.['x-forwarded-for'] || req?.headers?.['forwarded'] || req?.headers?.['x-real-ip']) return false
    const peer = String(req?.socket?.remoteAddress || '')
    if (!LOOPBACK.has(peer)) return false
    const hostHeader = String(req?.headers?.host || '').toLowerCase()
    let hostnameValue = ''
    try { hostnameValue = new URL('http://' + hostHeader).hostname } catch { return false }
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostnameValue)) return false
    const origin = req?.headers?.origin
    if (origin) { try { const parsed = new URL(origin); if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || parsed.host !== hostHeader) return false } catch { return false } }
    return true
  }

  async getAccessToken() { return this.secretStore?.get?.(DEFAULT_TOKEN_REF).catch(() => undefined) }

  setListenerStatus(status) {
    this.listenerStatus = status ? {
      running: status.running === true, error: status.error || '',
      urls: Array.isArray(status.urls) ? [...status.urls] : [],
      localUrl: status.localUrl || null,
    } : null
  }

  workflowView(record) {
    const draft = record.draft; const published = record.published
    const draftCheck = this.state.workflows.checks?.[record.id]?.draft || null
    const publishedCheck = this.state.workflows.checks?.[record.id]?.published || null
    const availability = this.workflowAvailability(record, { forPublished: true })
    return { id: record.id, archived: record.archived === true, createdAt: record.createdAt, updatedAt: record.updatedAt, draft: withoutTemplateId(draft), published: withoutTemplateId(published), draftCheck: draftCheck ? redactCheck(draftCheck) : null, publishedCheck: publishedCheck ? redactCheck(publishedCheck) : null, selfChecked: availability.selfChecked, availability }
  }

  async workflowsView() {
    return { workflows: Object.values(this.state.workflows.records).filter(r => !r.archived).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map(r => this.workflowView(r)), actions: ACTION_DEFINITIONS, appliedRevision: this.state.node.applied.revision }
  }

  normalizeWorkflow(input, previous = null) {
    const base = previous ? clone(previous) : { id: `workflow-${randomUUID()}`, revision: 0, resources: [], permissions: [], createdAt: nowIso() }
    const resources = asStringList(input.resources ?? base.resources)
    const permissions = normalizeGrants(input.permissions ?? base.permissions)
    const flow = normalizeFlowDefinition(input.flow === undefined ? (base.flow ?? null) : input.flow)
    const access = normalizeWorkflowAccess(input.access === undefined ? base.access : input.access)
    const taskPromptTemplate = input.taskPromptTemplate === undefined
      ? (base.taskPromptTemplate ? clone(base.taskPromptTemplate) : null)
      : normalizeTaskPromptTemplate(input.taskPromptTemplate)
    return {
      id: base.id, revision: (Number(base.revision) || 0) + 1,
      name: asText(input.name ?? base.name, 160), description: asText(input.description ?? base.description, 4000), resources, permissions, access, flow, taskPromptTemplate, createdAt: base.createdAt,
    }
  }

  async saveWorkflow(input = {}, { expectedRevision } = {}) {
    const records = this.state.workflows.records; const existing = input.id ? records[input.id] : null
    if (existing && expectedRevision !== undefined && Number(expectedRevision) !== existing.draft.revision) throw bad('WORKFLOW_CONFLICT', '工作流草稿已被更新，请重新载入。', 409)
    if (!asText(input.name) && !existing?.draft?.name) throw bad('WORKFLOW_NAME_REQUIRED', '工作流名称不能为空。', 400)
    const existingResources = [...this.state.node.desired.resources, ...this.state.node.applied.resources]
    const existingIds = new Set(existingResources.map(resource => resource.id))
    const proposals = Array.isArray(input.proposedResources) ? input.proposedResources : []
    const { newResources, keyToId } = materializeResourceProposals(proposals, existingIds)
    const proposalKeys = new Set(proposals.map(item => String(item?.key ?? '').trim()).filter(Boolean))
    const boundResources = []
    const bindResource = id => { if (!boundResources.includes(id)) boundResources.push(id) }
    for (const id of asStringList(input.resources ?? existing?.draft?.resources)) {
      const mapped = keyToId.get(id)
      if (mapped) { bindResource(mapped); continue }
      if (existingIds.has(id) || !proposalKeys.has(id)) bindResource(id)
    }
    for (const id of keyToId.values()) bindResource(id)
    const boundPermissions = []
    for (const item of Array.isArray(input.permissions) ? input.permissions : (existing?.draft?.permissions || [])) {
      const resourceId = asText(item?.resourceId, 100)
      const mapped = keyToId.get(resourceId)
      if (mapped) { boundPermissions.push({ ...item, resourceId: mapped }); continue }
      if (!proposalKeys.has(resourceId)) boundPermissions.push(item)
    }
    const draft = this.normalizeWorkflow({ ...input, resources: boundResources, permissions: boundPermissions }, existing?.draft)
    if (!draft.name) throw bad('WORKFLOW_NAME_REQUIRED', '工作流名称不能为空。', 400)
    if (!draft.description) throw bad('WORKFLOW_DESCRIPTION_REQUIRED', '工作流说明不能为空。', 400)
    if (newResources.length) {
      const desired = this.state.node.desired
      const merged = normalizeNodeConfig({ ...desired, revision: desired.revision + 1, resources: [...desired.resources, ...newResources] }, desired)
      const errors = structuralNodeErrors(merged)
      if (errors.length) throw bad('CONFIG_INVALID', errors.join('；'), 400)
      for (const resource of newResources) if (!merged.resources.some(item => item.id === resource.id)) throw bad('CONFIG_INVALID', '新资源编号冲突，请重试。', 409)
      this.state.node.desired = merged
    }
    const record = existing || { id: draft.id, createdAt: nowIso(), updatedAt: nowIso(), draft: null, published: null, archived: false }
    record.draft = draft; record.updatedAt = nowIso(); records[record.id] = record
    if (record.published && typeof record.published === 'object' && record.published.templateId !== undefined) { const cleanedPublished = clone(record.published); delete cleanedPublished.templateId; record.published = cleanedPublished }
    const previousChecks = this.state.workflows.checks[record.id] || {}
    this.state.workflows.checks[record.id] = { ...(previousChecks.published ? { published: previousChecks.published } : {}) }
    await this.persist(); return this.workflowView(record)
  }

  async composeWorkflow(description) {
    if (!this.workflowComposer) throw bad('WORKFLOW_COMPOSER_UNAVAILABLE', '当前没有可用的 AI 草稿生成器。', 503)
    const applied = this.state.node.applied
    const resources = applied.resources.map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, ceiling: resource.ceiling, actions: RESOURCE_TYPES[resource.kind]?.actions || [] }))
    const draft = this.cleanComposedDraft(await this.workflowComposer({ description, resources, actions: ACTION_DEFINITIONS, resourceTypes: RESOURCE_TYPES }))
    const flowNote = draft.flow ? '草稿已按描述规划节点流程，可在「节点流程」区查看和调整。' : ''
    return { draft, note: '这是草稿，可以直接发布；自检是可选项，未自检也能发布和执行。生成过程没有授予任何新权限。提议的新资源会在发布或自检时写入节点配置，登录凭据需要随后在节点资源页填写。' + flowNote }
  }

  cleanComposedDraft(raw) {
    const draft = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const existingResources = [...this.state.node.desired.resources, ...this.state.node.applied.resources]
    const existingIds = new Set(existingResources.map(resource => resource.id))
    const seen = new Set(existingIds)
    const proposals = []; const proposalsByKey = new Map()
    for (const item of Array.isArray(draft.proposedResources) ? draft.proposedResources : []) {
      const proposal = normalizeResourceProposal(item, seen)
      if (!proposal) continue
      seen.add(proposal.key)
      proposals.push(proposal); proposalsByKey.set(proposal.key, proposal)
    }
    const proposalKeys = new Set(proposalsByKey.keys())
    const resources = asStringList(draft.resources).filter(id => existingIds.has(id) || proposalKeys.has(id))
    const permissions = []
    for (const item of Array.isArray(draft.permissions) ? draft.permissions : []) {
      const resourceId = asText(item?.resourceId, 100); const action = asText(item?.action, 60)
      if (!resources.includes(resourceId)) continue
      if (proposalKeys.has(resourceId)) {
        if (!proposalsByKey.get(resourceId).ceiling.some(grant => grant.action === action)) continue
      } else {
        const resource = existingResources.find(entry => entry.id === resourceId)
        if (!resource || !(RESOURCE_TYPES[resource.kind]?.actions || []).includes(action)) continue
        if (!(resource.ceiling || []).some(grant => grant.action === action)) continue
      }
      permissions.push({ resourceId, action, scope: normalizeScope(item?.scope), required: item?.required === true })
    }
    return { name: asText(draft.name, 160), description: asText(draft.description, 4000), flow: normalizeFlowDefinition(draft.flow), resources, permissions, proposedResources: proposals }
  }

  async archiveWorkflow(id) {
    const record = this.state.workflows.records[id]; if (!record) throw bad('WORKFLOW_NOT_FOUND', '工作流不存在。', 404)
    record.archived = true; record.updatedAt = nowIso(); await this.persist(); return { ok: true }
  }

  async evaluateWorkflow(definition) {
    const blockers = []; const narrowed = []; const effective = []
    const applied = this.state.node.applied
    const nodeCheck = this.checkState(applied.revision)
    if (nodeCheck?.model?.bindingUsable !== true) blockers.push({ code: 'MODEL_BINDING_UNAVAILABLE', advisory: true, message: `工作流任务统一由节点通用 DSH Agent 执行，但${nodeCheck ? '当前绑定的模型未通过自检。' : '当前生效配置尚未自检，无法确认绑定模型可用。'}` })
    for (const resourceId of definition.resources) {
      if (!applied.resources.some(resource => resource.id === resourceId)) blockers.push({ code: 'RESOURCE_NOT_FOUND', message: `引用的资源不在当前生效配置中，请重新选择。`, resourceId })
    }
    for (const permission of definition.permissions) {
      const resource = applied.resources.find(r => r.id === permission.resourceId); const required = permission.required === true
      const fail = (reason, advisory = false) => {
        const entry = { message: reason, resourceId: permission.resourceId, action: permission.action, ...(advisory ? { advisory: true } : {}) }
        if (required) blockers.push({ code: 'CAPABILITY_UNAVAILABLE', ...entry })
        else narrowed.push({ code: 'CAPABILITY_NARROWED', ...entry })
      }
      if (!resource) { fail('引用的资源不在当前生效配置中。'); continue }
      if (!RESOURCE_TYPES[resource.kind].actions.includes(permission.action)) { fail(`资源“${resource.name}”不支持“${ACTION_DEFINITIONS[permission.action]?.label || permission.action}”。`); continue }
      if (!resource.ceiling.some(grant => grant.action === permission.action && scopeCovers(grant.scope, permission.scope))) { fail(`节点不允许资源“${resource.name}”执行“${ACTION_DEFINITIONS[permission.action]?.label || permission.action}”。`); continue }
      const check = this.resourceCheck(applied.revision, resource.id)
      if (!check) { fail(`资源“${resource.name}”尚未自检。`, true); continue }
      if (check.status !== 'ok') { fail(`资源“${resource.name}”自检未通过：${check.message}`, true); continue }
      if (resource.auth.method !== 'none' && check.secretRevision !== Number(this.state.node.secretRevisions?.[resource.id] || 0)) { fail(`资源“${resource.name}”的凭据已变化，重新自检可刷新验证结果。`, true); continue }
      if (!check.provenActions.includes(permission.action)) {
        const failedProbe = check.verification?.actions?.find(entry => entry.action === permission.action && entry.ok === false)
        fail(`资源“${resource.name}”的“${ACTION_DEFINITIONS[permission.action]?.label || permission.action}”尚未被实际验证${failedProbe ? `：${failedProbe.message}` : ''}。`, true)
        continue
      }
      effective.push({ ...clone(permission) })
    }
    return { ok: blockers.length === 0, blockers, narrowed, effective }
  }

  contextMatches(check) { return Boolean(check) && check.context === this.currentContext() }

  workflowAvailability(record, { forPublished = true } = {}) {
    const definition = forPublished ? record.published : record.draft
    if (!definition) return { available: false, selfChecked: false, blockers: [{ code: 'WORKFLOW_NOT_PUBLISHED', message: '工作流尚未发布。' }], narrowed: [], effective: [] }
    const saved = this.state.workflows.checks?.[record.id] || {}
    const check = forPublished ? saved.published : saved.draft
    if (!check || check.revision !== definition.revision) return { available: true, selfChecked: false, blockers: [{ code: 'WORKFLOW_NOT_CHECKED', message: '当前版本尚未自检。' }], narrowed: [], effective: [] }
    if (!this.contextMatches(check)) return { available: true, selfChecked: false, blockers: [{ code: 'CHECK_STALE', message: '节点、资源或凭据已变化，需要重新自检。' }], narrowed: [], effective: [] }
    const selfChecked = check.ok === true
    return { available: true, selfChecked, blockers: check.blockers || [], narrowed: check.narrowed || [], effective: selfChecked ? (check.effective || []) : [] }
  }

  async checkWorkflow(id, options = {}) {
    const record = this.state.workflows.records[id]; if (!record) throw bad('WORKFLOW_NOT_FOUND', '工作流不存在。', 404)
    const applied = this.state.node.applied
    const pending = []
    for (const permission of record.draft.permissions || []) {
      const resource = applied.resources.find(item => item.id === permission.resourceId)
      if (!resource || !verifiableWriteActions(resource).includes(permission.action)) continue
      const check = this.resourceCheck(applied.revision, resource.id)
      const secretCurrent = resource.auth.method === 'none' || check?.secretRevision === Number(this.state.node.secretRevisions?.[resource.id] || 0)
      if ((!check || check.status !== 'ok' || !check.provenActions.includes(permission.action) || !secretCurrent) && !pending.some(item => item.id === resource.id)) pending.push(resource)
    }
    if (pending.length) {
      if (options?.confirmWriteActions !== true) throw bad('WRITE_VERIFICATION_CONFIRM_REQUIRED', WRITE_VERIFICATION_CONFIRM_MESSAGE, 409)
      const checkState = this.checkState(applied.revision) || { revision: applied.revision, items: [], model: {}, resources: {} }
      for (const resource of pending) {
        const result = await this.performResourceCheck(resource, applied, applied.revision)
        checkState.resources = { ...(checkState.resources || {}), [resource.id]: result }
        const kept = (checkState.items || []).filter(item => !(item.resourceId === resource.id && String(item.code || '').startsWith('WRITE_VERIFICATION_')))
        checkState.items = [...kept, ...verificationWarningItems(resource, result)]
      }
      this.recordAuthoritativeCheck(checkState)
    }
    const evaluation = await this.evaluateWorkflow(record.draft)
    const resourceWarnings = []
    for (const resourceId of record.draft.resources || []) {
      const resource = applied.resources.find(item => item.id === resourceId)
      if (resource) resourceWarnings.push(...verificationWarningItems(resource, this.resourceCheck(applied.revision, resource.id)))
    }
    const check = { revision: record.draft.revision, checkedAt: nowIso(), context: this.currentContext(), ...evaluation, resourceWarnings }
    const saved = this.state.workflows.checks[id] = { ...(this.state.workflows.checks[id] || {}) }
    saved.draft = check
    if (record.published && record.published.revision === record.draft.revision) saved.published = clone(check)
    await this.persist(); return clone(check)
  }

  async publishWorkflow(id) {
    const record = this.state.workflows.records[id]; if (!record) throw bad('WORKFLOW_NOT_FOUND', '工作流不存在。', 404)
    const publishName = asText(record.draft?.name, 160)
    if (publishName && findWorkflowsByPublishedName(this.state.workflows.records, publishName).some(item => item.id !== id)) throw bad('WORKFLOW_NAME_CONFLICT', `名称“${publishName}”已被其他已发布工作流占用，请修改名称后再发布。`, 409)
    const draftCheck = this.state.workflows.checks?.[id]?.draft
    record.published = clone(record.draft); record.published.publishedAt = nowIso(); record.updatedAt = nowIso()
    const checks = this.state.workflows.checks[id] = this.state.workflows.checks[id] || {}
    if (draftCheck && draftCheck.revision === record.draft.revision) checks.published = clone(draftCheck)
    else checks.published = null
    await this.persist(); return this.workflowView(record)
  }

  authorizeAction({ workflowId, workflowRevision, resourceId, action, scope = {} } = {}) {
    const deny = code => ({ allowed: false, code, message: '当前动作没有有效授权。' } )
    const record = this.state.workflows.records[workflowId]
    if (!record?.published || record.published.revision !== workflowRevision) return deny('WORKFLOW_REVISION_MISMATCH')
    const availability = this.workflowAvailability(record, { forPublished: true })
    if (!availability.available) return deny('WORKFLOW_NOT_AVAILABLE')
    const declared = Array.isArray(record.published.permissions) ? record.published.permissions : []
    if (!declared.some(grant => grant.resourceId === resourceId && grant.action === action && scopeCovers(grant.scope, scope))) return deny('ACTION_NOT_GRANTED')
    const resource = this.state.node.applied.resources.find(item => item.id === resourceId)
    if (!resource || !RESOURCE_TYPES[resource.kind].actions.includes(action)) return deny('RESOURCE_ACTION_UNSUPPORTED')
    if (!resource.ceiling.some(grant => grant.action === action && scopeCovers(grant.scope, scope))) return deny('NODE_CEILING')
    return { allowed: true, code: 'ALLOWED', message: '已发布工作流声明的授权与节点上限都允许。' }
  }

  async admit(input = {}) {
    const builtins = new Set(['probe', 'file-echo'])
    if (!input.workflowId) {
      if (!builtins.has(String(input.workflow || ''))) throw bad('WORKFLOW_NOT_AVAILABLE', '必须选择已发布且当前可用的工作流。', 409)
      return { workflow: input.workflow || 'probe', builtin: true }
    }
    const record = this.state.workflows.records[input.workflowId]; if (!record?.published || record.archived) throw bad('WORKFLOW_NOT_AVAILABLE', '工作流尚未发布或已归档。', 409)
    if (input.mode === 'network') throw bad('WORKFLOW_REMOTE_UNSUPPORTED', 'workflowId 只用于在本节点解析工作流；跨节点执行请用工作流名称提交任务。', 409)
    const availability = this.workflowAvailability(record, { forPublished: true })
    const appliedResources = this.state.node.applied.resources
    const workResources = record.published.resources
      .map(resourceId => appliedResources.find(resource => resource.id === resourceId))
      .filter(Boolean)
      .map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, locator: resource.locator }))
    return { workflow: 'work', workflowId: record.id, workflowRevision: record.published.revision, workflowName: record.published.name, effectivePermissions: availability.selfChecked ? availability.effective : [], selfChecked: availability.selfChecked, workResources, flow: clone(record.published.flow || null) }
  }

  appliedPolicy() {
    return normalizeNodePolicy(this.state.node.applied)
  }

  autoInferenceCandidates({ callerNodeId } = {}) {
    const caller = typeof callerNodeId === 'string' ? callerNodeId.trim() : ''
    const entries = Object.values(this.state.workflows.records)
      .filter(record => !record.archived && record.published)
      .map(record => ({ id: record.id, name: asText(record.published.name, 160), access: record.published.access }))
    return filterAutoInferenceCandidates(entries, { callerNodeId: caller, ownerNodeId: this.nodeId })
      .map(({ id, name }) => ({ id, name }))
  }

  planWorkflowForCaller({ callerNodeId, workflowName, workflowId, explicit = false } = {}) {
    const records = this.state.workflows.records
    const caller = typeof callerNodeId === 'string' ? callerNodeId.trim() : ''
    let record = null
    if (workflowName) {
      const matches = findWorkflowsByPublishedName(records, workflowName)
      if (!matches.length) return { ok: false, code: 'WORKFLOW_NOT_FOUND', message: `本机没有已发布的同名工作流「${workflowName}」。` }
      if (matches.length > 1) return { ok: false, code: 'WORKFLOW_NAME_AMBIGUOUS', message: `本机有多个已发布工作流同名「${workflowName}」，不能确定执行对象。` }
      record = matches[0]
    } else if (workflowId) {
      record = records[workflowId] || null
      if (!record || record.archived === true || !record.published) return { ok: false, code: 'WORKFLOW_NOT_FOUND', message: '引用的工作流不存在、未发布或已归档。' }
    } else {
      return { ok: false, code: 'WORKFLOW_SELECTION_REQUIRED', message: '必须提供工作流名称或编号。' }
    }
    if (record.archived === true) return { ok: false, code: 'WORKFLOW_ARCHIVED', message: '工作流已归档，不能执行。' }
    const published = record.published
    if (!workflowAllows(published.access, { callerNodeId: caller, ownerNodeId: this.nodeId, explicit: explicit === true })) {
      return { ok: false, code: 'WORKFLOW_ACCESS_DENIED', message: '当前调用方没有使用该工作流的访问范围。' }
    }
    const applied = this.state.node.applied
    const referenced = Array.isArray(published.resources) ? published.resources : []
    const resources = referenced
      .map(resourceId => applied.resources.find(resource => resource.id === resourceId))
      .filter(Boolean)
      .map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, locator: resource.locator }))
    const availability = this.workflowAvailability(record, { forPublished: true })
    return {
      ok: true,
      plan: {
        workflowId: record.id,
        workflowName: asText(published.name, 160),
        revision: Number(published.revision) || 0,
        resources,
        resourcesComplete: resources.length === referenced.length,
        flow: clone(published.flow || null),
        permissions: availability.selfChecked ? clone(availability.effective || []) : [],
        selfChecked: availability.selfChecked === true,
        explicit: explicit === true,
        callerNodeId: caller,
      },
    }
  }

  revalidateWorkflowPlan(plan) {
    const deny = (code, message) => ({ ok: false, code, message })
    if (!plan || !plan.workflowId) return deny('WORKFLOW_BINDING_INVALID', '工作流绑定缺失。')
    const record = this.state.workflows.records[plan.workflowId]
    if (!record || record.archived === true) return deny('WORKFLOW_BINDING_ARCHIVED', '绑定的工作流已归档或已不存在，不能继续执行。')
    const published = record.published
    if (!published) return deny('WORKFLOW_BINDING_UNPUBLISHED', '绑定的工作流当前没有发布项，不能继续执行。')
    if (asText(published.name, 160) !== plan.workflowName) return deny('WORKFLOW_BINDING_RENAMED', `绑定的工作流名称已变化（${plan.workflowName}），不能继续执行。`)
    if ((countPublishedNames(this.state.workflows.records).get(plan.workflowName) || 0) !== 1) return deny('WORKFLOW_BINDING_NAME_REUSED', '同名工作流已被其他发布项占用，不能确定执行对象。')
    if (!workflowAllows(published.access, { callerNodeId: plan.callerNodeId, ownerNodeId: this.nodeId, explicit: plan.explicit === true })) return deny('WORKFLOW_BINDING_ACCESS_DENIED', '工作流访问范围已收紧，当前调用方不能再使用。')
    const applied = this.state.node.applied
    const referenced = Array.isArray(published.resources) ? published.resources : []
    const missing = referenced.filter(resourceId => !applied.resources.some(resource => resource.id === resourceId))
    if (missing.length) return deny('WORKFLOW_BINDING_RESOURCES_INCOMPLETE', '绑定的工作流引用的资源已不在当前生效配置中，不能继续执行。')
    if ((Number(published.revision) || 0) < (Number(plan.revision) || 0)) return deny('WORKFLOW_BINDING_REVISION', '工作流发布修订回退，绑定不可信。')
    return { ok: true }
  }

  filteredCapabilityWorkflows({ callerNodeId = '', autoOnly = false } = {}) {
    const records = Object.values(this.state.workflows.records).filter(record => !record.archived && record.published)
    const caller = typeof callerNodeId === 'string' ? callerNodeId.trim() : ''
    if (!caller) return records.filter(record => normalizeWorkflowAccess(record.published.access).scope === 'public')
    const allowedIds = new Set(filterWorkflowsByAccess(
      records.map(record => ({ id: record.id, access: record.published.access })),
      { callerNodeId: caller, ownerNodeId: this.nodeId, explicit: autoOnly === true ? false : true },
    ).map(item => item.id))
    return records.filter(record => allowedIds.has(record.id))
  }

  discoveryFor(callerNodeId = '') {
    const applied = this.state.node.applied
    const caller = typeof callerNodeId === 'string' ? callerNodeId.trim() : ''
    const workflows = this.filteredCapabilityWorkflows({ callerNodeId: caller, autoOnly: false })
      .sort((a, b) => String(a.published.name).localeCompare(String(b.published.name)))
      .slice(0, DISCOVERY_WORKFLOW_LIMIT)
      .map(record => ({
        name: asText(record.published.name, 160),
        description: asText(record.published.description, 4000),
        revision: Number(record.published.revision) || 0,
        selfChecked: this.workflowAvailability(record, { forPublished: true }).selfChecked === true,
        taskPromptTemplate: record.published.taskPromptTemplate ? clone(record.published.taskPromptTemplate) : null,
      }))
    return {
      node: { name: asText(applied.name, 120), description: asText(applied.description, 1000) },
      workflows,
    }
  }

  localCapabilityContext(options = {}) {
    const optionsSource = options && typeof options === 'object' ? options : {}
    const callerNodeId = typeof optionsSource.callerNodeId === 'string' ? optionsSource.callerNodeId.trim() : ''
    const autoOnly = optionsSource.autoOnly === true
    const applied = this.state.node.applied
    const status = this.nodeStatus()
    return {
      nodeId: this.nodeId,
      node: {
        name: asText(applied.name, 120),
        description: asText(applied.description, CAPABILITY_NODE_DESCRIPTION_LIMIT),
        revision: applied.revision,
      },
      environment: {
        platform: platform(),
        arch: process.arch,
        release: release(),
        hostname: hostname(),
        nodeVersion: process.version,
      },
      selfCheck: {
        completed: this.selfCheckCompleted(),
        canStart: status.canStart === true,
        state: status.state,
      },
      resources: applied.resources.slice(0, CAPABILITY_RESOURCE_LIMIT).map(resource => {
        const resourceCheck = this.resourceCheck(applied.revision, resource.id)
        return {
          id: resource.id,
          name: asText(resource.name, 120),
          kind: resource.kind,
          ceiling: (resource.ceiling || []).map(grant => grant.action),
          provenActions: [...(resourceCheck?.provenActions || [])],
          status: resourceCheck ? (resourceCheck.status === 'ok' ? 'ok' : 'blocked') : 'unchecked',
        }
      }),
      workflows: this.filteredCapabilityWorkflows({ callerNodeId, autoOnly })
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, CAPABILITY_WORKFLOW_LIMIT)
        .map(record => {
          const availability = this.workflowAvailability(record, { forPublished: true })
          return {
            id: record.id,
            name: asText(record.published.name, 160),
            description: asText(record.published.description, CAPABILITY_WORKFLOW_DESCRIPTION_LIMIT),
            resources: (record.published.resources || [])
              .map(resourceId => applied.resources.find(resource => resource.id === resourceId)?.name)
              .filter(Boolean),
            available: availability.available === true,
            selfChecked: availability.selfChecked === true,
            flowSummary: summarizeFlow(record.published.flow),
          }
        }),
    }
  }
}
