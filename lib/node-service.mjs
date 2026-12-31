import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { assertInside, nowIso, readJson, safeName, sha256, writeJsonAtomic } from './util.mjs'
import { LINK_TOKEN_REF } from './node-configuration.mjs'
import { normalizeNodePolicy, normalizeTaskControls } from './access-policy.mjs'
import { normalizeBlockEntries, normalizeBlockTarget, normalizeDiscovery, normalizeIp } from './peer-policy.mjs'
import { addSeenNodes, createSeenNodeMatcher, createSeenNodes, normalizeSeenNodes } from './propagation-filter.mjs'

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PROTOCOL_VERSION = 5
const DEFAULT_CONFIG = {
  schemaVersion: 1, enabled: true, host: '127.0.0.1', port: 8790, publicBaseUrl: '',
  taskDeadlineMs: 2 * 60 * 60 * 1000, selectionMs: 30000,
  maxFileBytes: 512 * 1024 * 1024, acceptWorkflows: ['probe', 'file-echo'],
}

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function asPositiveInt(value, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}
function normalizeBaseUrl(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '')
  if (!text) return ''
  const parsed = new URL(text)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw Object.assign(new Error('节点地址只支持 http 或 https'), { code: 'BAD_PEER_URL' })
  return parsed.toString().replace(/\/+$/, '')
}
function isSecret(value) { return typeof value === 'string' && value.length >= 32 && value.length <= 512 }
function sameSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest())
}
function secretHash(value) { return createHash('sha256').update(String(value)).digest('hex') }
function sameSecretHash(value, hash) {
  if (typeof value !== 'string' || !isSecret(value) || !/^[0-9a-f]{64}$/i.test(String(hash || ''))) return false
  return timingSafeEqual(Buffer.from(secretHash(value), 'hex'), Buffer.from(String(hash), 'hex'))
}
function errorMessage(error) { return String(error?.message || error || '连接失败').slice(0, 400) }
function bad(code, message, status = 400) { return Object.assign(new Error(message), { code, status }) }
function displayFileName(value) {
  let name = String(value ?? 'file').replaceAll('\\', '/').split('/').pop() ?? 'file'
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+$/, '').trim()
  return (name || 'file').slice(0, 180)
}
function storedExtension(name) {
  const ext = extname(name).toLowerCase()
  return /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : ''
}
function errorCode(error, fallback = 'NODE_ERROR') { return error?.code || fallback }

function artifactMediaType(name) {
  const lower = String(name || '').toLowerCase()
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'application/gzip'
  if (lower.endsWith('.zip')) return 'application/zip'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.log')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

function pastDeadline(expiresAt, now = Date.now()) {
  const timestamp = Date.parse(expiresAt)
  return !Number.isFinite(timestamp) || now >= timestamp
}

const CATALOG_NODE_NAME_LIMIT = 120
const CATALOG_NODE_DESCRIPTION_LIMIT = 1000
const CATALOG_WORKFLOW_NAME_LIMIT = 160
const CATALOG_WORKFLOW_DESCRIPTION_LIMIT = 4000
function catalogText(value, limit) { return typeof value === 'string' ? value.trim().slice(0, limit) : '' }
function catalogTime(value) { const text = typeof value === 'string' ? value.trim() : ''; return text ? text.slice(0, 64) : null }
function catalogRevision(value) { const n = Number(value); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0 }
function catalogTemplate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  try { return JSON.parse(JSON.stringify(value)) } catch { return null }
}

function normalizeFitFlags(result) {
  return {
    workflowMatched: result?.workflowMatched === true,
    matchedWorkflowId: typeof result?.matchedWorkflowId === 'string' && result.matchedWorkflowId ? result.matchedWorkflowId.slice(0, 160) : null,
    matchedWorkflowName: typeof result?.matchedWorkflowName === 'string' && result.matchedWorkflowName ? result.matchedWorkflowName.slice(0, 200) : null,
  }
}

function candidateFitFlags(offer) {
  const fit = offer?.fitAssessment && typeof offer.fitAssessment === 'object' ? offer.fitAssessment : null
  return fit ? normalizeFitFlags(fit) : {}
}

function parseCandidateFlags(body) {
  const flags = {}
  if (body.workflowMatched !== undefined) {
    if (typeof body.workflowMatched !== 'boolean') throw Object.assign(new Error('候选节点适配标志无效。'), { code: 'CANDIDATE_ASSESSMENT_INVALID', status: 400 })
    flags.workflowMatched = body.workflowMatched
  }
  if (body.matchedWorkflowId !== undefined && body.matchedWorkflowId !== null) {
    const id = String(body.matchedWorkflowId).trim()
    if (id) flags.matchedWorkflowId = id.slice(0, 160)
  }
  if (body.matchedWorkflowName !== undefined && body.matchedWorkflowName !== null) {
    const name = String(body.matchedWorkflowName).trim()
    if (name) flags.matchedWorkflowName = name.slice(0, 200)
  }
  return flags
}

function legacyRemoteSpec(taskId, state) {
  const startedAt = state.startedAt || state.updatedAt || nowIso()
  const sourceNodeId = String(state.sourceNodeId || '')
  return {
    schemaVersion: 1, taskId, title: '远端任务 ' + taskId.slice(0, 8),
    description: '旧版接收节点只保存了状态，没有保存任务标题和描述。',
    workflow: 'work', mode: 'remote', origin: 'remote', sourceNodeId,
    trigger: { kind: 'peer', peer: { nodeId: sourceNodeId } }, createdAt: startedAt, files: [],
  }
}


function mergeWorkResources(...groups) {
  const merged = []; const seen = new Set()
  for (const group of groups) for (const item of Array.isArray(group) ? group : []) {
    const key = String(item?.locator || '')
    if (!key || seen.has(key)) continue
    seen.add(key); merged.push(item)
  }
  return merged
}
function mergeFileEntries(existing, additions) {
  const byId = new Map((Array.isArray(existing) ? existing : []).map(file => [String(file?.fileId || ''), file]))
  for (const file of Array.isArray(additions) ? additions : []) byId.set(String(file?.fileId || ''), { ...(byId.get(String(file?.fileId || '')) || {}), ...file })
  return [...byId.values()]
}
function remoteSpecFromOffer(offer, sourceBase) {
  const sourceNodeId = String(offer.source?.nodeId || '')
  const createdAt = offer.createdAt || nowIso()
  const spec = {
    schemaVersion: 1, taskId: offer.taskId, title: String(offer.title || '远端任务').slice(0, 200),
    description: String(offer.description || '').slice(0, 20000), workflow: String(offer.workflow || 'work').slice(0, 80),
    mode: 'remote', origin: 'remote', sourceNodeId, sourceBaseUrl: sourceBase || '', selfChecked: offer.selfChecked === true,
    targetNodeId: typeof offer.targetNodeId === 'string' && offer.targetNodeId ? offer.targetNodeId : null,
    workflowName: typeof offer.workflowName === 'string' && offer.workflowName ? offer.workflowName : null,
    trigger: { kind: 'peer', peer: { nodeId: sourceNodeId, baseUrl: sourceBase || '' } }, createdAt, files: [],
  }
  if (offer.work && typeof offer.work === 'object') spec.work = clone(offer.work)
  Object.assign(spec, candidateFitFlags(offer))
  return spec
}

export function computeBroadcastTargets(peers, seenNodes) {
  const filter = normalizeSeenNodes(seenNodes)
  if (!filter) return []
  const matches = createSeenNodeMatcher(filter)
  return (Array.isArray(peers) ? peers : []).filter(peer => peer && peer.baseUrl && !matches(String(peer.nodeId ?? '')))
}

export class NodeService extends EventEmitter {
  constructor({ rootDir, defaultConfig = {}, logger = console, fetchImpl = globalThis.fetch, secretStore = null } = {}) {
    super()
    if (!rootDir) throw new Error('NodeService 需要 rootDir')
    this.rootDir = resolve(rootDir)
    this.defaultConfig = clone(defaultConfig)
    this.logger = logger
    this.fetchImpl = fetchImpl
    this.secretStore = secretStore
    this.tasksDir = join(this.rootDir, 'tasks')
    this.peersDir = join(this.rootDir, 'peers')
    this.remoteDir = join(this.rootDir, 'remote')
    this.configFile = join(this.rootDir, 'node.json')
    this.seenFile = join(this.rootDir, 'seen-offers.json')
    this.blocksFile = join(this.rootDir, 'blocks.json')
    this.tasks = new Map(); this.remoteTasks = new Map(); this.peers = new Map(); this.seenOffers = new Map(); this.timers = new Map()
    this.pendingAccepts = new Map(); this.taskWrites = new Map(); this.backgroundWrites = new Set()
  this.configData = null; this.nodeId = null; this.workflowGate = null; this.blocks = []; this.discoveryProvider = null
    this.workRunner = null; this.workResourcesProvider = null; this.selfCheckProvider = null; this.fitAssessor = null
    this.policyProvider = null; this.workflowPlanProvider = null; this.bindingValidator = null; this.autoCandidateProvider = null
  }
  selfCheckedNow() {
    try { return Boolean(this.selfCheckProvider?.() === true) } catch { return false }
  }
  appliedPolicyNow() {
    let policy = null
    try { policy = typeof this.policyProvider === 'function' ? this.policyProvider() : null } catch { policy = null }
    return normalizeNodePolicy(policy)
  }
  planForCaller(input = {}) {
    if (typeof this.workflowPlanProvider !== 'function') return { ok: false, code: 'WORKFLOW_PLAN_UNAVAILABLE', message: '节点没有提供工作流计划接口。' }
    try {
      const planned = this.workflowPlanProvider(input)
      return planned && typeof planned === 'object' ? planned : { ok: false, code: 'WORKFLOW_PLAN_FAILED', message: '工作流计划返回了无效结果。' }
    } catch (error) { return { ok: false, code: errorCode(error, 'WORKFLOW_PLAN_FAILED'), message: String(error?.message ?? error) } }
  }
  autoCandidatesFor(input = {}) {
    if (typeof this.autoCandidateProvider !== 'function') return []
    try {
      const candidates = this.autoCandidateProvider(input)
      return Array.isArray(candidates) ? candidates.filter(item => item && item.id) : []
    } catch { return [] }
  }
  async failTask(taskId, code, message) {
    await this.setTaskState(taskId, { status: 'failed', error: { code, message: String(message || code) } })
  }
  makePolicyCheck(spec = {}) {
    const callerNodeId = String(spec.sourceNodeId || this.nodeId || '')
    return async () => {
      const policy = this.appliedPolicyNow()
      if (!policy.allowExecute) throw Object.assign(new Error('节点执行许可已被收紧，任务按策略终止。'), { code: 'WORK_POLICY_REVOKED' })
      const binding = spec.selectedWorkflow && typeof spec.selectedWorkflow === 'object' ? spec.selectedWorkflow : null
      const explicit = Boolean(spec.workflowName)
      if (binding && typeof this.bindingValidator === 'function') {
        const result = this.bindingValidator({ workflowId: binding.workflowId, workflowName: binding.workflowName, revision: binding.revision, callerNodeId, explicit })
        if (result && result.ok === false) throw Object.assign(new Error(result.message || '工作流绑定已失效，任务按策略终止。'), { code: 'WORKFLOW_BINDING_INVALID' })
      }
      if (!explicit) {
        if (policy.workMode === 'workflow-strict') throw Object.assign(new Error('节点已切换到 workflow-strict，未显式指定工作流的任务不能继续在本机执行。'), { code: 'WORK_POLICY_REVOKED' })
        if (policy.workMode === 'workflow-auto' && !binding) throw Object.assign(new Error('节点已切换到 workflow-auto，没有工作流绑定的任务不能继续在本机执行。'), { code: 'WORK_POLICY_REVOKED' })
      }
    }
  }

  async init() {
    await mkdir(this.tasksDir, { recursive: true }); await mkdir(this.peersDir, { recursive: true }); await mkdir(this.remoteDir, { recursive: true })
    const saved = await readJson(this.configFile, null)
    const merged = { ...DEFAULT_CONFIG, ...this.defaultConfig, ...(saved ?? {}) }
    merged.nodeId = saved?.nodeId || merged.nodeId || randomUUID()
    merged.acceptWorkflows = [...new Set((Array.isArray(merged.acceptWorkflows) ? merged.acceptWorkflows : DEFAULT_CONFIG.acceptWorkflows).map(String))]
    merged.selectionMs = asPositiveInt(merged.selectionMs, DEFAULT_CONFIG.selectionMs, 0, 86400000)
    merged.taskDeadlineMs = asPositiveInt(merged.taskDeadlineMs, DEFAULT_CONFIG.taskDeadlineMs, 100, 2592000000)
    merged.maxFileBytes = asPositiveInt(merged.maxFileBytes, DEFAULT_CONFIG.maxFileBytes, 1, 17179869184)
    merged.port = asPositiveInt(merged.port, DEFAULT_CONFIG.port, 0, 65535)
    this.configData = merged; this.nodeId = merged.nodeId
    await this.saveConfig(); await this.loadTasks(); await this.loadRemoteTasks(); await this.loadPeers(); await this.loadSeenOffers(); await this.loadBlocks(); await this.restoreTaskTimers()
    return this
  }
  config() { return clone(this.configData) }
  async saveConfig() { await writeJsonAtomic(this.configFile, this.configData) }
  async saveConfigPatch(patch = {}) {
    const next = { ...this.configData, ...patch, nodeId: this.nodeId }
    if (patch.acceptWorkflows) next.acceptWorkflows = [...new Set(patch.acceptWorkflows.map(String))]
    next.selectionMs = asPositiveInt(next.selectionMs, DEFAULT_CONFIG.selectionMs, 0, 86400000)
    next.taskDeadlineMs = asPositiveInt(next.taskDeadlineMs, DEFAULT_CONFIG.taskDeadlineMs, 100, 2592000000)
    next.maxFileBytes = asPositiveInt(next.maxFileBytes, DEFAULT_CONFIG.maxFileBytes, 1, 17179869184)
    next.port = asPositiveInt(next.port, DEFAULT_CONFIG.port, 0, 65535)
    this.configData = next; await this.saveConfig(); return this.config()
  }
  async setPublicBaseUrl(url) { this.configData.publicBaseUrl = String(url ?? '').trim().replace(/\/+$/, ''); await this.saveConfig(); return this.configData.publicBaseUrl }
  async loadTasks() {
    const entries = await readdir(this.tasksDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || !UUID_RE.test(entry.name)) continue
      const spec = await readJson(join(this.tasksDir, entry.name, 'task.json'), null)
      const state = await readJson(join(this.tasksDir, entry.name, 'state.json'), null)
      if (spec && state) this.tasks.set(entry.name, { spec, state })
    }
  }
  async loadRemoteTasks() {
    this.remoteTasks.clear()
    const sourceDirs = await readdir(this.remoteDir, { withFileTypes: true }).catch(() => [])
    for (const sourceEntry of sourceDirs) {
      if (!sourceEntry.isDirectory()) continue
      const sourceDir = join(this.remoteDir, sourceEntry.name)
      const taskDirs = await readdir(sourceDir, { withFileTypes: true }).catch(() => [])
      for (const taskEntry of taskDirs) {
        if (!taskEntry.isDirectory() || !UUID_RE.test(taskEntry.name)) continue
        const dir = join(sourceDir, taskEntry.name)
        const state = await readJson(join(dir, 'state.json'), null)
        if (!state) continue
        const savedSpec = await readJson(join(dir, 'task.json'), null)
        const spec = savedSpec || legacyRemoteSpec(taskEntry.name, state)
        this.remoteTasks.set(taskEntry.name, { spec, state, dir })
      }
    }
  }
  async loadPeers() {
    const entries = await readdir(this.peersDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const peer = await readJson(join(this.peersDir, entry.name), null)
      if (!peer?.nodeId) continue
      if (peer.discovery === undefined) peer.discovery = null
      if (peer.discoveryError === undefined) peer.discoveryError = null
      this.peers.set(peer.nodeId, peer)
    }
  }
  async loadSeenOffers() {
    const saved = await readJson(this.seenFile, []); const now = Date.now()
    for (const item of Array.isArray(saved) ? saved : []) if (item?.offerId && Number(item.expiresAt) > now) this.seenOffers.set(String(item.offerId), Number(item.expiresAt))
  }
  async loadBlocks() {
    const saved = await readJson(this.blocksFile, null)
    this.blocks = normalizeBlockEntries(saved).entries
    await this.saveBlocks()
  }
  async restoreTaskTimers() {
    const now = Date.now()
    for (const [taskId, record] of this.tasks) {
      const state = record.state
      if (TERMINAL.has(state.status)) continue
      const attempt = state.attempt && typeof state.attempt === 'object' ? state.attempt : null
      const deadlineAt = Date.parse(String(attempt?.expiresAt || record.spec.expiresAt || ''))
      if (attempt && (attempt.grantedNodeId || attempt.status === 'granted')) {
        if (!Number.isFinite(deadlineAt)) { this.scheduleRecoveredFailure(taskId); continue }
        const delay = now >= deadlineAt ? 5 : deadlineAt - now + 50
        this.setTaskTimer(taskId, 'execute', setTimeout(() => { void this.expireGrantedTask(taskId, attempt.attemptId) }, delay))
        continue
      }
      if (state.status === 'dispatching' && attempt && Number.isFinite(deadlineAt)) {
        const selectionAt = Date.parse(String(attempt.selectionDeadline || ''))
        const selectionDelay = Math.max(0, (Number.isFinite(selectionAt) ? selectionAt : now) - now)
        this.setTaskTimer(taskId, 'selection', setTimeout(() => { this.onSelectionDeadline(taskId, attempt.attemptId) }, selectionDelay))
        this.setTaskTimer(taskId, 'expire', setTimeout(() => { void this.expireAttempt(taskId, attempt.attemptId) }, now >= deadlineAt ? 5 : deadlineAt - now + 50))
        continue
      }
      this.scheduleRecoveredFailure(taskId)
    }
    for (const record of this.remoteTasks.values()) {
      if (TERMINAL.has(record.state.status)) continue
      const finishedAt = nowIso()
      record.state = { ...record.state, status: 'failed', updatedAt: finishedAt, finishedAt, error: { code: 'NODE_RESTARTED', message: '执行节点服务已重启，任务执行中断。' } }
      await writeJsonAtomic(join(record.dir, 'state.json'), record.state).catch(() => {})
    }
  }
  scheduleRecoveredFailure(taskId) {
    this.setTaskTimer(taskId, 'recover', setTimeout(() => {
      const record = this.tasks.get(taskId)
      if (!record || TERMINAL.has(record.state.status)) return
      const phase = record.state.status === 'running' ? 'execute' : 'dispatch'
      void this.setTaskState(taskId, { status: 'failed', error: { code: 'NODE_RESTARTED', message: '节点服务已重启，任务没有可恢复的分发或执行状态，已终止。', phase, retryable: true, suggestedActions: ['resubmit_task'] } })
        .catch(() => {})
    }, 5))
  }
  async saveBlocks() { await writeJsonAtomic(this.blocksFile, { schemaVersion: 1, entries: clone(this.blocks) }) }
  async saveSeenOffers() {
    const now = Date.now()
    for (const [offerId, expiresAt] of this.seenOffers) if (expiresAt <= now) this.seenOffers.delete(offerId)
    const write = writeJsonAtomic(this.seenFile, [...this.seenOffers].map(([offerId, expiresAt]) => ({ offerId, expiresAt })))
    this.backgroundWrites.add(write)
    try { await write } finally { this.backgroundWrites.delete(write) }
  }
  taskDir(taskId) { if (!UUID_RE.test(String(taskId))) throw Object.assign(new Error('任务 ID 无效'), { code: 'BAD_TASK_ID' }); return join(this.tasksDir, taskId) }
  taskRecord(taskId) { const record = this.tasks.get(String(taskId)); if (!record) throw Object.assign(new Error('任务不存在'), { code: 'TASK_NOT_FOUND', status: 404 }); return record }
  getTask(taskId) { const record = this.tasks.get(String(taskId)) || this.remoteTasks.get(String(taskId)); return record ? this.taskView(record) : null }
  async listTasks() {
    return [...this.tasks.values(), ...this.remoteTasks.values()]
      .sort((a, b) => String(b.spec.createdAt).localeCompare(String(a.spec.createdAt)))
      .map(record => this.taskView(record))
  }
  pageUrl(taskId) { return this.configData.publicBaseUrl ? `${this.configData.publicBaseUrl}/tasks/${taskId}` : `/tasks/${taskId}` }
  taskView(record) {
    const { spec, state } = record
    const publicState = clone(state)
    if (publicState.attempt) { delete publicState.attempt.offerTokenHash; delete publicState.attempt.attemptTokenHash }
    const remote = spec.origin === 'remote'
    const files = (spec.files ?? []).map(file => ({ fileId: file.fileId, name: file.name, mediaType: file.mediaType, size: file.size, sha256: file.sha256, role: file.role, createdAt: file.createdAt, downloadUrl: `/tasks/${spec.taskId}/files/${file.fileId}`, ...(remote ? {} : { nodeDownloadUrl: `/api/node/v1/tasks/${spec.taskId}/files/${file.fileId}` }) }))
    return { ...clone(spec), selfChecked: spec.selfChecked === true, files, ...publicState, pageUrl: this.pageUrl(spec.taskId) }
  }
  async writeTaskJson(file, data) {
    for (let attempt = 0; ; attempt++) {
      try { await writeJsonAtomic(file, data); return }
      catch (error) {
        if (attempt >= 2 || !['EPERM', 'EBUSY', 'ENOENT'].includes(String(error?.code))) throw error
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
  }
  async saveTask(taskId) {
    const record = this.taskRecord(taskId); const dir = this.taskDir(taskId)
    const previous = (this.taskWrites.get(taskId) ?? Promise.resolve()).catch(() => {})
    const current = previous.then(() => this.writeTaskJson(join(dir, 'task.json'), record.spec))
      .then(() => this.writeTaskJson(join(dir, 'state.json'), record.state))
    this.taskWrites.set(taskId, current)
    await current
    this.emit('change', this.taskView(record))
  }
  async setTaskState(taskId, patch = {}) {
    const record = this.taskRecord(taskId)
    const next = { ...record.state, ...patch, updatedAt: nowIso() }
    if (TERMINAL.has(next.status) && !next.finishedAt) next.finishedAt = nowIso()
    record.state = next; await this.saveTask(taskId); return this.taskView(record)
  }
  async createTask(input = {}, options = {}) {
    const title = String(input.title ?? '').trim().slice(0, 200)
    const description = String(input.description ?? '').trim().slice(0, 20000)
    if (!title) throw Object.assign(new Error('任务名称不能为空'), { code: 'TASK_TITLE_REQUIRED', status: 400 })
    if (!description) throw Object.assign(new Error('任务描述不能为空'), { code: 'TASK_DESCRIPTION_REQUIRED', status: 400 })
    const controls = normalizeTaskControls({ targetNodeId: input.targetNodeId, workflowName: input.workflowName })
    const explicitMode = input.mode === 'network' ? 'network' : input.mode === 'local' ? 'local' : ''
    const hasWorkflowSelection = Boolean(String(input.workflow ?? '').trim() || String(input.workflowId ?? '').trim())
    const requestedWorkflow = hasWorkflowSelection ? String(input.workflow || 'configured-workflow').trim().slice(0, 80) : 'work'
    const admission = this.workflowGate && hasWorkflowSelection
      ? await this.workflowGate({ workflow: requestedWorkflow, workflowId: input.workflowId, mode: explicitMode || 'local' })
      : { workflow: requestedWorkflow }
    const workflow = String(admission.workflow || requestedWorkflow).slice(0,80)
    if (controls.workflowName && workflow !== 'work') {
      throw Object.assign(new Error('workflowName 只适用于通用 work 任务，不能与其他工作流一起提交。'), { code: 'WORKFLOW_NAME_NOT_APPLICABLE', status: 400 })
    }
    const autoRoute = workflow === 'work' && !explicitMode && !admission.workflowId
    if (admission.workflowId && controls.targetNodeId && controls.targetNodeId !== this.nodeId) {
      throw Object.assign(new Error('工作流编号只用于本机执行，不能定向到其他节点。'), { code: 'WORKFLOW_TARGET_CONFLICT', status: 400 })
    }
    const mode = controls.targetNodeId === this.nodeId ? 'local' : (explicitMode || 'local')
    const specWorkflowName = controls.workflowName || (admission.workflowId ? admission.workflowName : null) || null
    const work = workflow === 'work' ? {
      resources: clone(admission.workflowId ? (admission.workResources || []) : (typeof this.workResourcesProvider === 'function' ? (this.workResourcesProvider() || []) : [])),
      ...(admission.flow && typeof admission.flow === 'object' ? { flow: clone(admission.flow) } : {}),
    } : null
    const taskId = randomUUID()
    const selectionMs = asPositiveInt(input.selectionMs, this.configData.selectionMs, 0, 86400000)
    const taskDeadlineMs = asPositiveInt(input.taskDeadlineMs, this.configData.taskDeadlineMs, 100, 2592000000)
    const createdAt = nowIso(); const expiresAt = new Date((Date.parse(createdAt) || Date.now()) + taskDeadlineMs).toISOString(); const dir = this.taskDir(taskId)
    for (const name of ['input','output','workspace','tmp']) await mkdir(join(dir,name), { recursive: true })
    const selfChecked = admission.workflowId ? admission.selfChecked === true : this.selfCheckedNow()
    const spec = { schemaVersion: 1, taskId, title, description, workflow, targetNodeId: controls.targetNodeId, workflowName: specWorkflowName, ...(admission.workflowId ? { workflowId: admission.workflowId, workflowRevision: admission.workflowRevision, admittedPermissions: clone(admission.effectivePermissions || []), workflowMatched: true, matchedWorkflowId: admission.workflowId, matchedWorkflowName: admission.workflowName ?? null, selectedWorkflow: { nodeId: this.nodeId, workflowId: admission.workflowId, workflowName: admission.workflowName ?? null, revision: Number(admission.workflowRevision) || 0, selectedBy: 'task' } } : {}), mode, selfChecked, ...(autoRoute ? { autoRoute: true } : {}), ...(work ? { work } : {}), probeReply: typeof input.probeReply === 'string' ? input.probeReply.slice(0,20000) : '好', sourceNodeId: this.nodeId, sourceAssessment: input.sourceAssessment && typeof input.sourceAssessment === 'object' ? clone(input.sourceAssessment) : { summary: autoRoute ? '先做本机轻量适配推断；不适合时向已关联节点广播邀请' : mode === 'network' ? '源节点选择网络执行' : '源节点本地执行' }, trigger: clone(options.trigger ?? input.trigger ?? { kind: 'api' }), selectionMs, taskDeadlineMs, createdAt, expiresAt, files: [] }
    const state = { schemaVersion: 1, status: 'queued', createdAt, updatedAt: createdAt, startedAt: null, finishedAt: null, attempt: null, result: null, error: null }
    this.tasks.set(taskId, { spec, state }); await this.saveTask(taskId)
    for (const attachment of Array.isArray(input.attachments) ? input.attachments : []) {
      await this.addFile(taskId, { name: attachment?.name, mediaType: attachment?.mimeType || attachment?.mediaType || 'application/octet-stream', role: 'input', data: Buffer.isBuffer(attachment?.data) ? attachment.data : Buffer.from(attachment?.data ?? '') })
    }
    if (mode === 'network') void this.dispatchTask(taskId); else void this.runLocalTask(taskId)
    return this.taskView(this.taskRecord(taskId))
  }
  async waitForTask(taskId, { timeoutMs = 5000 } = {}) {
    const id = String(taskId)
    for (;;) {
      const pending = this.taskWrites.get(id)
      if (pending) await pending
      const current = this.getTask(id)
      if (!current) throw Object.assign(new Error('任务不存在'), { code: 'TASK_NOT_FOUND', status: 404 })
      if (TERMINAL.has(current.status)) {
        const latest = this.taskWrites.get(id)
        if (latest && latest !== pending) { await latest; continue }
        return current
      }
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => { this.removeListener('change', onChange); reject(Object.assign(new Error('等待任务超时'), { code: 'WAIT_TIMEOUT' })) }, Math.max(50, timeoutMs))
        const onChange = task => {
          if (task.taskId !== id || !TERMINAL.has(task.status)) return
          clearTimeout(timer); this.removeListener('change', onChange); resolvePromise(task)
        }
        this.on('change', onChange)
      })
    }
  }
  setTaskTimer(taskId, slot, timer) {
    const entry = this.timers.get(taskId) || {}
    if (entry[slot]) clearTimeout(entry[slot])
    timer.unref?.()
    entry[slot] = timer
    this.timers.set(taskId, entry)
  }
  clearTaskTimer(taskId) {
    const entry = this.timers.get(taskId)
    if (!entry) return
    for (const timer of Object.values(entry)) if (timer) clearTimeout(timer)
    this.timers.delete(taskId)
  }
  async assessTaskFit(task, context = {}) {
    let result
    try {
      result = await this.fitAssessor({ taskId: task.taskId, title: task.title, description: task.description, workflow: task.workflow, callerNodeId: context.callerNodeId || null, mode: context.mode || null, autoOnly: context.autoOnly === true })
    } catch (error) {
      throw Object.assign(new Error(`任务适配评估失败：${errorMessage(error)}`), { code: 'FIT_ASSESSMENT_FAILED' })
    }
    if (!result || typeof result !== 'object' || !['local', 'forward'].includes(result.verdict)) {
      throw Object.assign(new Error('任务适配评估返回无效结果。'), { code: 'FIT_ASSESSMENT_INVALID' })
    }
    return result
  }
  async runLocalTask(taskId) {
    const record = this.taskRecord(taskId); if (record.state.status !== 'queued') return
    const spec = record.spec
    if (spec.targetNodeId && spec.targetNodeId !== this.nodeId) { await this.routeToNetwork(taskId); return }
    const targetSelf = spec.targetNodeId === this.nodeId
    const policy = this.appliedPolicyNow()
    if (spec.workflow === 'work' && spec.workflowId) {
      if (!policy.allowExecute) { await this.failTask(taskId, 'EXECUTION_DISABLED', '节点当前禁止执行任务。'); return }
      const admitBinding = spec.selectedWorkflow && typeof spec.selectedWorkflow === 'object' ? spec.selectedWorkflow : null
      if (admitBinding && typeof this.bindingValidator === 'function') {
        const admitResult = this.bindingValidator({ workflowId: admitBinding.workflowId, workflowName: admitBinding.workflowName, revision: admitBinding.revision, callerNodeId: spec.sourceNodeId || this.nodeId, explicit: true })
        if (admitResult && admitResult.ok === false) { await this.failTask(taskId, 'WORKFLOW_BINDING_INVALID', admitResult.message || '工作流绑定已失效，任务按策略终止。'); return }
      }
    }
    if (spec.workflow === 'work' && !spec.workflowId) {
      if (spec.workflowName) {
        const decision = this.decideNamedWork(spec)
        if (decision.action !== 'local') {
          if (targetSelf || decision.action === 'fail') { await this.failTask(taskId, decision.code, decision.message); return }
          await this.routeToNetwork(taskId, decision); return
        }
        this.applyLocalBinding(record, decision.binding, 'task')
        await this.saveTask(taskId)
      } else if (policy.workMode === 'workflow-strict') {
        const message = 'workflow-strict 模式的源节点不在本机执行，任务广播给已关联节点。'
        if (targetSelf) { await this.failTask(taskId, 'WORK_MODE_STRICT_SOURCE', message); return }
        await this.routeToNetwork(taskId, { message }); return
      } else if (policy.workMode === 'workflow-auto') {
        const decision = await this.decideAutoWork(spec)
        if (decision.action === 'fail') { await this.failTask(taskId, decision.code, decision.message); return }
        if (decision.action !== 'local') {
          if (targetSelf) { await this.failTask(taskId, decision.code, decision.message); return }
          await this.routeToNetwork(taskId, decision); return
        }
        this.applyLocalBinding(record, decision.binding, 'node')
        if (decision.fitFlags) Object.assign(record.spec, decision.fitFlags)
        await this.saveTask(taskId)
      } else if (!policy.allowExecute) {
        const message = '节点当前禁止执行任务。'
        if (targetSelf) { await this.failTask(taskId, 'EXECUTION_DISABLED', message); return }
        await this.routeToNetwork(taskId, { message }); return
      } else if (spec.autoRoute === true && typeof this.fitAssessor === 'function') {
        try {
          const assessment = await this.assessTaskFit(spec, { callerNodeId: this.nodeId, mode: 'resource', autoOnly: true })
          Object.assign(record.spec, normalizeFitFlags(assessment))
          await this.saveTask(taskId)
          if (assessment.verdict === 'forward') {
            if (targetSelf) { await this.failTask(taskId, 'FIT_FORWARD', '目标节点为本机，但本机适配推断判定不适合本机执行。'); return }
            await this.routeToNetwork(taskId); return
          }
        } catch (error) {
          await this.setTaskState(taskId, { status: 'failed', error: { code: 'FIT_ASSESSMENT_FAILED', message: String(error?.message ?? error) } })
          return
        }
      }
    }
    await this.setTaskState(taskId, { status: 'running', startedAt: nowIso() })
    try {
      let summary = ''; let artifacts = []
      if (record.spec.workflow === 'probe') summary = record.spec.probeReply || '好'
      else if (record.spec.workflow === 'file-echo') summary = `收到 ${record.spec.files.filter(f => f.role === 'input').length} 个输入文件`
      else if (record.spec.workflow === 'work') {
        if (!this.workRunner) throw Object.assign(new Error('当前节点没有可用的通用任务执行器。'), { code: 'WORK_RUNNER_UNAVAILABLE' })
        const workspaceDir = join(this.taskDir(taskId), 'workspace')
        const deliverablesDir = join(workspaceDir, 'deliverables')
        await mkdir(deliverablesDir, { recursive: true })
        const report = await this.workRunner(this.workInputFor(record, { workspaceDir, deliverablesDir, inputs: this.localInputManifest(record) }))
        summary = String(report?.summary ?? '').trim().slice(0, 40000) || '任务已完成。'
        artifacts = await this.storeLocalArtifacts(taskId, report?.artifacts, workspaceDir)
      }
      else if (record.spec.workflow === 'fail') throw Object.assign(new Error('按任务要求模拟执行失败'), { code: 'EXECUTION_FAILED' })
      else throw Object.assign(new Error(`本地节点不支持工作流 ${record.spec.workflow}`), { code: 'UNSUPPORTED_WORKFLOW' })
      await this.setTaskState(taskId, { status: 'succeeded', result: { summary, kind: artifacts.length ? 'files' : 'text', artifacts }, error: null })
    } catch (error) {
      await this.setTaskState(taskId, { status: 'failed', error: { code: errorCode(error), message: String(error?.message ?? error) } })
    }
  }
  decideNamedWork(spec) {
    const policy = this.appliedPolicyNow()
    if (!policy.allowExecute) return { action: 'forward', code: 'EXECUTION_DISABLED', message: '节点当前禁止执行任务。' }
    const planned = this.planForCaller({ callerNodeId: this.nodeId, workflowName: spec.workflowName, explicit: true })
    if (!planned.ok) return { action: 'forward', code: planned.code, message: planned.message }
    if (!this.workRunner) return { action: 'forward', code: 'WORK_RUNNER_UNAVAILABLE', message: '当前节点没有可用的通用任务执行器。' }
    if (!planned.plan.resourcesComplete) return { action: 'forward', code: 'WORKFLOW_RESOURCES_UNAVAILABLE', message: '工作流引用的资源不在当前生效配置中。' }
    return { action: 'local', binding: planned.plan }
  }
  async decideAutoWork(spec) {
    const policy = this.appliedPolicyNow()
    if (!policy.allowExecute) return { action: 'forward', code: 'EXECUTION_DISABLED', message: '节点当前禁止执行任务。' }
    const candidates = this.autoCandidatesFor({ callerNodeId: this.nodeId })
    if (!candidates.length) return { action: 'forward', code: 'NO_AUTO_CANDIDATES', message: '没有已授权可用于自动推断的工作流候选。' }
    if (!this.workRunner) return { action: 'forward', code: 'WORK_RUNNER_UNAVAILABLE', message: '当前节点没有可用的通用任务执行器。' }
    if (typeof this.fitAssessor !== 'function') return { action: 'forward', code: 'FIT_ASSESSOR_UNAVAILABLE', message: '没有可用的适配推断器，不能完成工作流绑定。' }
    let assessment
    try { assessment = await this.assessTaskFit(spec, { callerNodeId: this.nodeId, mode: 'workflow-auto', autoOnly: true }) }
    catch (error) { return { action: 'fail', code: 'FIT_ASSESSMENT_FAILED', message: String(error?.message ?? error) } }
    if (assessment.verdict !== 'local' || assessment.workflowMatched !== true || !assessment.matchedWorkflowId) return { action: 'forward', code: 'NO_WORKFLOW_MATCH', message: '自动推断没有匹配到已授权工作流。' }
    if (!candidates.some(item => String(item.id) === String(assessment.matchedWorkflowId))) return { action: 'forward', code: 'AUTO_CANDIDATE_NOT_ALLOWED', message: '自动推断选择的工作流不在获准候选中。' }
    const planned = this.planForCaller({ callerNodeId: this.nodeId, workflowId: assessment.matchedWorkflowId, explicit: false })
    if (!planned.ok) return { action: 'forward', code: planned.code, message: planned.message }
    if (!planned.plan.resourcesComplete) return { action: 'forward', code: 'WORKFLOW_RESOURCES_UNAVAILABLE', message: '工作流引用的资源不在当前生效配置中。' }
    return { action: 'local', binding: planned.plan, fitFlags: normalizeFitFlags(assessment) }
  }
  applyLocalBinding(record, binding, selectedBy) {
    const spec = record.spec
    spec.selectedWorkflow = { nodeId: this.nodeId, workflowId: binding.workflowId, workflowName: binding.workflowName, revision: Number(binding.revision) || 0, selectedBy }
    spec.workflowMatched = true
    spec.matchedWorkflowId = binding.workflowId
    spec.matchedWorkflowName = binding.workflowName
    spec.work = { ...(spec.work || {}), resources: clone(binding.resources || []), ...(binding.flow ? { flow: clone(binding.flow) } : {}) }
  }
  workInputFor(record, { workspaceDir, deliverablesDir, deadlineAt, inputs = [] }) {
    return {
      taskId: record.spec.taskId, title: record.spec.title, description: record.spec.description,
      sourceNodeId: record.spec.sourceNodeId || this.nodeId, workspaceDir, deliverablesDir,
      resources: clone(record.spec.work?.resources || []),
      flow: clone(record.spec.work?.flow || null), deadlineAt: deadlineAt || record.spec.expiresAt,
      workflowMatched: record.spec.workflowMatched,
      matchedWorkflowId: record.spec.matchedWorkflowId ?? null,
      matchedWorkflowName: record.spec.matchedWorkflowName ?? null,
      schedulingGuidance: this.appliedPolicyNow().schedulingGuidance,
      policyCheck: this.makePolicyCheck(record.spec),
      inputs: clone(inputs),
    }
  }
  localInputManifest(record) {
    const inputDir = join(this.taskDir(record.spec.taskId), 'input')
    return (record.spec.files ?? []).filter(file => file.role === 'input').map(file => ({
      fileId: file.fileId, name: file.name, mediaType: file.mediaType, size: file.size, sha256: file.sha256,
      path: assertInside(inputDir, join(inputDir, file.storedName || file.fileId)),
    }))
  }
  async storeLocalArtifacts(taskId, artifacts, workspaceDir) {
    const stored = []
    for (const item of Array.isArray(artifacts) ? artifacts.slice(0, 20) : []) {
      const source = assertInside(workspaceDir, resolve(workspaceDir, String(item?.path ?? '')))
      const data = await readFile(source)
      const name = displayFileName(item?.name || basename(source))
      stored.push(await this.saveFileStream(taskId, { name, mediaType: item?.mediaType || artifactMediaType(name), role: 'output', stream: Readable.from([data]), expectedSha256: sha256(data) }))
    }
    return stored
  }
  async routeToNetwork(taskId, decision = null) {
    const record = this.taskRecord(taskId)
    record.spec.mode = 'network'
    record.spec.sourceAssessment = { ...(record.spec.sourceAssessment || {}), summary: String(decision?.message || '本机无法完成，已向已关联节点广播邀请').slice(0, 400) }
    await this.setTaskState(taskId, { status: 'queued', startedAt: null, result: null, error: null })
    await this.dispatchTask(taskId)
  }
  async dispatchTask(taskId) {
    const record = this.taskRecord(taskId); if (record.spec.mode !== 'network' || record.state.status !== 'queued') return
    const initialSeenNodes = createSeenNodes([this.nodeId])
    const targets = computeBroadcastTargets(this.listPeers(), initialSeenNodes)
    if (!targets.length) {
      await this.setTaskState(taskId, { status: 'failed', error: { code: 'NO_CANDIDATE_CONNECTED', message: '没有可以转发任务邀请的已关联节点。', phase: 'dispatch', retryable: true, suggestedActions: ['check_peer_reachability', 'clarify_description', 'split_request_in_chat'] } })
      return
    }
    const now = Date.now()
    const expiresAt = Date.parse(record.spec.expiresAt)
    const selectionDeadline = Math.min(now + asPositiveInt(record.spec.selectionMs, DEFAULT_CONFIG.selectionMs, 0, 86400000), expiresAt)
    const offerToken = randomBytes(32).toString('base64url')
    const attempt = { attemptId: randomUUID(), offerId: randomUUID(), status: 'offered', createdAt: new Date(now).toISOString(), expiresAt: record.spec.expiresAt, selectionDeadline: new Date(selectionDeadline).toISOString(), grantedNodeId: null, grantedBaseUrl: null, grantedAt: null, candidateNodeId: null, offerTokenHash: secretHash(offerToken) }
    if (record.spec.autoRoute === true && record.spec.workflowMatched !== undefined) record.spec.workflowMatched = false
    await this.setTaskState(taskId, { status: 'dispatching', attempt, startedAt: null })
    record.state.attempt = attempt
    this.setTaskTimer(taskId, 'selection', setTimeout(() => { this.onSelectionDeadline(taskId, attempt.attemptId) }, Math.max(0, selectionDeadline - Date.now())))
    this.setTaskTimer(taskId, 'expire', setTimeout(() => { void this.expireAttempt(taskId, attempt.attemptId) }, Math.max(20, expiresAt - Date.now() + 50)))
    const offer = this.buildOfferFromRecord(taskId, offerToken)
    const prepared = await Promise.all(targets.map(async peer => {
      const nodeId = String(peer.nodeId)
      try { return { peer, nodeId, token: await this.getOutboundCredential(nodeId) } }
      catch { return { peer, nodeId, token: undefined } }
    }))
    const seenNodes = addSeenNodes(initialSeenNodes, prepared.filter(entry => entry.token).map(entry => entry.nodeId))
    const wrapper = { seenNodes, offer }
    const dispatchResults = await Promise.all(prepared.map(async ({ peer, nodeId, token }) => {
      try {
        if (!token) {
          this.logger.warn?.(`[node] 任务 ${taskId} 未向节点 ${nodeId} 发送任务邀请：缺少关联凭据`)
          return { nodeId, delivered: false, accepted: false, forwarded: false, error: 'PEER_CREDENTIAL_MISSING', message: '缺少关联凭据，未发送任务邀请' }
        }
        const response = await this.postJson(`${peer.baseUrl}/api/node/v1/offers`, wrapper, 5000, token)
        const accepted = response?.accepted === true
        const result = { nodeId, delivered: true, accepted, forwarded: response?.forwarded === true, ...(Number.isFinite(Number(response?.forwardedCount)) ? { forwardedCount: Number(response.forwardedCount) } : {}), ...(accepted ? {} : { reason: String(response?.reason || 'NO_REASON').slice(0, 120) }) }
        if (!accepted) this.logger.warn?.(`[node] 任务 ${taskId} 的任务邀请未被节点 ${nodeId} 接受：${result.reason}`)
        return result
      } catch (error) {
        const code = errorCode(error, 'DISPATCH_FAILED')
        const message = errorMessage(error)
        this.logger.warn?.(`[node] 任务 ${taskId} 向节点 ${nodeId} 发送任务邀请失败：${code} ${message}`)
        return { nodeId, delivered: false, accepted: false, forwarded: false, error: code, message }
      }
    }))
    const dispatched = this.tasks.get(taskId)
    if (dispatched?.state.attempt?.attemptId === attempt.attemptId && !TERMINAL.has(dispatched.state.status) && !dispatched.state.attempt.grantedNodeId) {
      dispatched.state.attempt = { ...dispatched.state.attempt, dispatchResults }
      await this.saveTask(taskId)
    }
  }
  onSelectionDeadline(taskId, attemptId) {
    const record = this.tasks.get(taskId)
    if (!record || record.state.attempt?.attemptId !== attemptId) return
    if (TERMINAL.has(record.state.status) || record.state.attempt.grantedNodeId) return
    if (pastDeadline(record.state.attempt.expiresAt)) { void this.expireAttempt(taskId, attemptId); return }
    const queue = this.pendingAccepts.get(taskId + ':' + attemptId)
    if (queue && !queue.settled && queue.candidates.length) this.settleAcceptQueue(taskId, record.state.attempt, queue)
  }
  async expireAttempt(taskId, attemptId) {
    const record = this.tasks.get(taskId)
    if (!record || record.state.attempt?.attemptId !== attemptId || TERMINAL.has(record.state.status) || record.state.attempt.grantedNodeId) return
    this.discardPendingAccepts(taskId, attemptId, Object.assign(new Error('任务邀请已过期'), { code: 'OFFER_EXPIRED', status: 409 }))
    await this.setTaskState(taskId, { status: 'failed', error: { code: 'NO_CANDIDATE_CONNECTED', message: '任务邀请有效期内没有候选节点直接连接源节点并接受任务。', phase: 'dispatch', retryable: true, suggestedActions: ['check_peer_reachability', 'clarify_description', 'split_request_in_chat'] } })
  }
  buildOfferFromRecord(taskId, offerToken = '') {
    const record = this.taskRecord(taskId); const attempt = record.state.attempt; if (!attempt) return null
    return { protocolVersion: PROTOCOL_VERSION, offerId: attempt.offerId, taskId, attemptId: attempt.attemptId, source: { nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, protocolVersion: PROTOCOL_VERSION }, title: record.spec.title, description: record.spec.description, workflow: record.spec.workflow, ...(record.spec.targetNodeId ? { targetNodeId: record.spec.targetNodeId } : {}), ...(record.spec.workflowName ? { workflowName: record.spec.workflowName } : {}), selfChecked: record.spec.selfChecked === true, probeReply: record.spec.probeReply, ...(record.spec.work ? { work: clone(record.spec.work) } : {}), sourceAssessment: clone(record.spec.sourceAssessment), files: record.spec.files.filter(f => f.role === 'input').map(file => ({ fileId: file.fileId, name: file.name, mediaType: file.mediaType, size: file.size, sha256: file.sha256, downloadPath: `/api/node/v1/tasks/${taskId}/files/${file.fileId}` })), createdAt: attempt.createdAt, expiresAt: attempt.expiresAt, ...(record.spec.workflowMatched !== undefined ? { workflowMatched: record.spec.workflowMatched === true } : {}), ...(record.spec.matchedWorkflowId !== undefined ? { matchedWorkflowId: record.spec.matchedWorkflowId ?? null } : {}), ...(record.spec.matchedWorkflowName !== undefined ? { matchedWorkflowName: record.spec.matchedWorkflowName ?? null } : {}), offerToken }
  }
  async postJson(url, payload, timeoutMs = 5000, token = '') {
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    const response = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) { const error = new Error(body?.error?.message || `HTTP ${response.status}`); error.code = body?.error?.code || `HTTP_${response.status}`; error.status = response.status; throw error }
    return body
  }
  async handleOffer(wrapper = {}, { fromNodeId = '' } = {}) {
    if (fromNodeId) this.assertNodeNotBlocked(String(fromNodeId))
    const offer = wrapper?.offer
    if (!offer || offer.protocolVersion !== PROTOCOL_VERSION || !UUID_RE.test(String(offer.taskId || '')) || !UUID_RE.test(String(offer.offerId || ''))) throw Object.assign(new Error('任务邀请无效'), { code: 'BAD_OFFER', status: 400 })
    const seenNodes = normalizeSeenNodes(wrapper.seenNodes)
    if (!seenNodes) throw Object.assign(new Error('任务邀请传播过滤器无效。'), { code: 'OFFER_SEEN_INVALID', status: 400 })
    if (pastDeadline(offer.expiresAt)) return { ok: true, accepted: false, forwarded: false, reason: 'EXPIRED' }
    if (this.seenOffers.has(offer.offerId)) return { ok: true, accepted: false, forwarded: false, reason: 'DUPLICATE' }
    if (!isSecret(offer.offerToken)) throw Object.assign(new Error('任务邀请缺少临时凭据'), { code: 'OFFER_CREDENTIAL_MISSING', status: 403 })
    this.seenOffers.set(offer.offerId, Date.parse(offer.expiresAt)); void this.saveSeenOffers().catch(() => {})
    const policy = this.appliedPolicyNow()
    const targetSelf = Boolean(offer.targetNodeId) && String(offer.targetNodeId) === String(this.nodeId)
    const targetOther = Boolean(offer.targetNodeId) && !targetSelf
    let canAccept = false; let binding = null; let fitFlags = null; let reason = null
    if (targetOther) {
      reason = 'TARGET_NOT_THIS_NODE'
    } else if (!policy.allowExecute) {
      reason = 'EXECUTION_DISABLED'
    } else if (offer.workflow === 'work') {
      if (offer.workflowName) {
        const planned = this.planForCaller({ callerNodeId: String(offer.source?.nodeId || ''), workflowName: offer.workflowName, explicit: true })
        if (!planned.ok) reason = planned.code
        else if (!this.workRunner) reason = 'WORK_RUNNER_UNAVAILABLE'
        else if (!planned.plan.resourcesComplete) reason = 'WORKFLOW_RESOURCES_UNAVAILABLE'
        else { canAccept = true; binding = planned.plan }
      } else if (!this.workRunner) {
        reason = 'WORK_RUNNER_UNAVAILABLE'
      } else if (policy.workMode === 'workflow-strict') {
        reason = 'WORK_MODE_STRICT'
      } else if (policy.workMode === 'workflow-auto') {
        const callerNodeId = String(offer.source?.nodeId || '')
        const candidates = this.autoCandidatesFor({ callerNodeId })
        if (!candidates.length) reason = 'NO_AUTO_CANDIDATES'
        else if (typeof this.fitAssessor !== 'function') reason = 'FIT_ASSESSOR_UNAVAILABLE'
        else {
          let assessment
          try { assessment = await this.assessTaskFit({ taskId: offer.taskId, title: offer.title, description: offer.description, workflow: offer.workflow }, { callerNodeId, mode: 'workflow-auto', autoOnly: true }) }
          catch { return { ok: true, accepted: false, forwarded: false, reason: 'FIT_ASSESSMENT_FAILED' } }
          if (assessment.verdict !== 'local' || assessment.workflowMatched !== true || !assessment.matchedWorkflowId) reason = 'NO_WORKFLOW_MATCH'
          else if (!candidates.some(item => String(item.id) === String(assessment.matchedWorkflowId))) reason = 'AUTO_CANDIDATE_NOT_ALLOWED'
          else {
            const planned = this.planForCaller({ callerNodeId, workflowId: assessment.matchedWorkflowId, explicit: false })
            if (!planned.ok) reason = planned.code
            else if (!planned.plan.resourcesComplete) reason = 'WORKFLOW_RESOURCES_UNAVAILABLE'
            else { canAccept = true; binding = planned.plan; fitFlags = normalizeFitFlags(assessment) }
          }
        }
      } else if (typeof this.fitAssessor === 'function') {
        const callerNodeId = String(offer.source?.nodeId || '')
        let assessment
        try { assessment = await this.assessTaskFit({ taskId: offer.taskId, title: offer.title, description: offer.description, workflow: offer.workflow }, { callerNodeId, mode: policy.workMode, autoOnly: true }) }
        catch { return { ok: true, accepted: false, forwarded: false, reason: 'FIT_ASSESSMENT_FAILED' } }
        if (assessment.verdict === 'local') { canAccept = true; fitFlags = normalizeFitFlags(assessment) }
        else reason = 'FIT_FORWARD'
      } else {
        canAccept = true
      }
    } else {
      canAccept = this.configData.acceptWorkflows.includes(offer.workflow)
      if (!canAccept) reason = 'WORKFLOW_NOT_ACCEPTED'
    }
    if (canAccept) {
      const accepted = await this.acceptFromSource(offer, fitFlags, binding)
      if (accepted) return { ok: true, accepted: true, forwarded: false }
      if (accepted === false) return { ok: true, accepted: false, forwarded: false, reason: 'NOT_GRANTED' }
      return { ok: true, accepted: false, forwarded: false, reason: 'SOURCE_UNREACHABLE' }
    }
    const forwardAllowed = policy.allowForward && !targetSelf
    if (forwardAllowed) {
      const visited = addSeenNodes(seenNodes, [this.nodeId])
      const targets = computeBroadcastTargets(this.listPeers(), visited)
      const prepared = await Promise.all(targets.map(async peer => {
        try { return { peer, token: await this.getOutboundCredential(peer.nodeId) } }
        catch { return { peer, token: undefined } }
      }))
      for (const { peer } of prepared.filter(entry => !entry.token)) this.logger.warn?.(`[node] 节点 ${peer.nodeId} 缺少关联凭据，未转发任务邀请`)
      const forwarding = prepared.filter(entry => entry.token)
      const forwardedSeenNodes = addSeenNodes(visited, forwarding.map(entry => String(entry.peer.nodeId)))
      const results = await Promise.allSettled(forwarding.map(async ({ peer, token }) => {
        try { await this.postJson(`${peer.baseUrl}/api/node/v1/offers`, { seenNodes: forwardedSeenNodes, offer }, 5000, token) }
        catch (error) { this.logger.warn?.(`[node] 转发邀请到 ${peer.nodeId} 失败：${error?.message || error}`) }
      }))
      const forwardedCount = results.filter(result => result.status === 'fulfilled').length
      return { ok: true, accepted: false, forwarded: forwardedCount > 0, forwardedCount, reason }
    }
    void this.sendDiagnosticRejection(offer, reason || 'NO_ALLOWED_ACTION', '该节点不能接受此任务邀请，也没有允许的转发动作。')
    return { ok: true, accepted: false, forwarded: false, reason: reason || 'NO_ALLOWED_ACTION' }
  }
  async acceptFromSource(offer, fitFlags = null, binding = null) {
    const sourceBase = normalizeBaseUrl(offer.source?.baseUrl); if (!sourceBase) return false
    const peerToken = randomBytes(32).toString('base64url')
    const selfChecked = this.selfCheckedNow()
    const offerRemaining = Date.parse(offer.expiresAt) - Date.now()
    const acceptTimeoutMs = Number.isFinite(offerRemaining) ? Math.max(5000, Math.min(86400000 + 5000, offerRemaining + 5000)) : 5000
    const body = { offerId: offer.offerId, attemptId: offer.attemptId, nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, peerToken, selfChecked }
    if (fitFlags) Object.assign(body, fitFlags)
    if (binding) body.binding = { workflowId: binding.workflowId, workflowName: binding.workflowName, revision: binding.revision }
    try {
      const response = await this.postJson(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/accept`, body, acceptTimeoutMs, offer.offerToken)
      if (!response?.grant) return false
      if (!isSecret(response.grant.attemptToken) || !isSecret(response.grant.peerToken)) throw new Error('授予响应缺少任务或节点凭据')
      await this.setInboundCredential(offer.source.nodeId, peerToken)
      await this.setOutboundCredential(offer.source.nodeId, response.grant.peerToken)
      await this.upsertPeer({ nodeId: offer.source.nodeId, baseUrl: sourceBase, source: 'dynamic', online: true })
      const assessedOffer = fitFlags ? { ...offer, selfChecked, fitAssessment: fitFlags } : { ...offer, selfChecked }
      void this.executeRemoteTask(assessedOffer, response.grant, binding).catch(error => this.logger.warn?.(`[node] 远端任务异常：${error?.message || error}`))
      return true
    } catch (error) { return error?.status === 409 ? false : undefined }
  }
  async uploadRemoteArtifacts(sourceBase, offer, grant, attemptToken, dir, workspaceDir, artifacts) {
    const uploaded = []
    for (const item of Array.isArray(artifacts) ? artifacts.slice(0, 20) : []) {
      const source = assertInside(workspaceDir, resolve(workspaceDir, String(item?.path ?? '')))
      const bytes = await readFile(source)
      const name = displayFileName(item?.name || basename(source))
      const fileId = randomUUID()
      const upload = await this.fetchImpl(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/files/${fileId}?role=output&name=${encodeURIComponent(name)}&attemptId=${encodeURIComponent(grant.attemptId)}`, { method: 'PUT', headers: { 'content-type': item?.mediaType || artifactMediaType(name), 'x-content-sha256': sha256(bytes), 'x-node-id': this.nodeId, authorization: `Bearer ${attemptToken}` }, body: bytes, signal: AbortSignal.timeout(120000) })
      const payload = await upload.json().catch(() => ({}))
      if (!upload.ok || !payload?.file) throw Object.assign(new Error(payload?.error?.message || `上传产物失败：${upload.status}`), { code: 'OUTPUT_UPLOAD_FAILED' })
      uploaded.push(payload.file); await writeFile(join(dir, 'output', fileId), bytes).catch(() => {})
    }
    return uploaded
  }
  async downloadRemoteInputFiles({ sourceBase, attemptToken, files, inputDir }) {
    const manifest = []
    const limit = asPositiveInt(this.configData.maxFileBytes, DEFAULT_CONFIG.maxFileBytes, 1, 17179869184)
    await mkdir(inputDir, { recursive: true })
    for (const file of Array.isArray(files) ? files : []) {
      const fileId = String(file?.fileId ?? '')
      if (!UUID_RE.test(fileId)) throw Object.assign(new Error('远端输入文件 ID 无效'), { code: 'INPUT_FILE_INVALID' })
      const expectedSha = String(file?.sha256 ?? '').toLowerCase()
      const declaredSize = Number(file?.size)
      const downloadPath = String(file?.downloadPath ?? '')
      if (!/^[0-9a-f]{64}$/.test(expectedSha) || !Number.isInteger(declaredSize) || declaredSize < 0 || declaredSize > limit || !downloadPath.startsWith('/') || downloadPath.includes('..')) {
        throw Object.assign(new Error(`远端输入文件清单无效：${fileId}`), { code: 'INPUT_MANIFEST_INVALID' })
      }
      const response = await this.fetchImpl(`${sourceBase}${downloadPath}`, { headers: { authorization: `Bearer ${attemptToken}` }, signal: AbortSignal.timeout(30000) })
      if (!response.ok) throw Object.assign(new Error(`下载输入文件失败：${response.status}`), { code: 'INPUT_DOWNLOAD_FAILED' })
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length !== declaredSize || bytes.length > limit || sha256(bytes) !== expectedSha) {
        throw Object.assign(new Error(`输入文件校验失败：${file?.name || fileId}`), { code: 'INPUT_HASH_MISMATCH' })
      }
      const name = displayFileName(file?.name)
      const target = assertInside(inputDir, join(inputDir, `${fileId}${storedExtension(name)}`))
      await writeFile(target, bytes)
      manifest.push({ fileId, name, mediaType: String(file?.mediaType ?? 'application/octet-stream').slice(0, 160), size: bytes.length, sha256: expectedSha, path: target })
    }
    return manifest
  }
  async executeRemoteTask(offer, grant, binding = null) {
    const sourceBase = normalizeBaseUrl(offer.source?.baseUrl) || ''
    const sourceNodeId = String(offer.source?.nodeId || '')
    const dir = join(this.remoteDir, safeName(sourceNodeId, 80), offer.taskId)
    for (const name of ['input','output','workspace','tmp']) await mkdir(join(dir,name), { recursive: true })
    const record = {
      dir,
      spec: remoteSpecFromOffer(offer, sourceBase),
      state: { schemaVersion: 1, offerId: offer.offerId, taskId: offer.taskId, attemptId: grant.attemptId, sourceNodeId, status: 'running', createdAt: offer.createdAt || nowIso(), startedAt: nowIso(), updatedAt: nowIso(), finishedAt: null, result: null, error: null },
    }
    this.remoteTasks.set(offer.taskId, record)
    const setRemoteState = async patch => {
      const next = { ...record.state, ...patch, updatedAt: nowIso() }
      if (TERMINAL.has(next.status) && !next.finishedAt) next.finishedAt = nowIso()
      record.state = next; await writeJsonAtomic(join(dir, 'state.json'), next)
    }
    await writeJsonAtomic(join(dir, 'task.json'), record.spec)
    await writeJsonAtomic(join(dir, 'state.json'), record.state)
    if (!isSecret(grant.attemptToken)) throw Object.assign(new Error('授予响应缺少任务回源凭据'), { code: 'ATTEMPT_CREDENTIAL_MISSING', status: 403 })
    const attemptToken = grant.attemptToken
    try {
      let summary = ''; let artifacts = []
      if (offer.workflow === 'probe') summary = String(offer.probeReply ?? '好')
      else if (offer.workflow === 'file-echo') {
        const inputs = await this.downloadRemoteInputFiles({ sourceBase, attemptToken, files: offer.files, inputDir: join(dir, 'input') })
        for (const input of inputs) {
          const bytes = await readFile(input.path)
          const outputId = randomUUID()
          const upload = await this.fetchImpl(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/files/${outputId}?role=output&name=${encodeURIComponent(input.name)}&attemptId=${encodeURIComponent(grant.attemptId)}`, { method: 'PUT', headers: { 'content-type': input.mediaType || 'application/octet-stream', 'x-node-id': this.nodeId, authorization: `Bearer ${attemptToken}` }, body: bytes, signal: AbortSignal.timeout(30000) })
          const uploaded = await upload.json().catch(() => ({}))
          if (!upload.ok || !uploaded?.file) throw Object.assign(new Error(uploaded?.error?.message || `上传产物失败：${upload.status}`), { code: 'OUTPUT_UPLOAD_FAILED' })
          artifacts.push(uploaded.file); await writeFile(join(dir, 'output', outputId), bytes)
        }
        summary = `已回传 ${artifacts.length} 个文件`
      } else if (offer.workflow === 'work') {
        if (!this.workRunner) throw Object.assign(new Error('执行节点没有可用的通用任务执行器。'), { code: 'WORK_RUNNER_UNAVAILABLE' })
        const workspaceDir = join(dir, 'workspace'); const deliverablesDir = join(workspaceDir, 'deliverables')
        await mkdir(deliverablesDir, { recursive: true })
        const inputs = await this.downloadRemoteInputFiles({ sourceBase, attemptToken, files: offer.files, inputDir: join(dir, 'input') })
        if (inputs.length) {
          record.spec.files = mergeFileEntries(record.spec.files, inputs.map(item => ({ fileId: item.fileId, name: item.name, mediaType: item.mediaType, role: 'input', size: item.size, sha256: item.sha256, storedName: basename(item.path), createdAt: nowIso() })))
          await writeJsonAtomic(join(dir, 'task.json'), record.spec)
        }
        const localResources = typeof this.workResourcesProvider === 'function' ? (this.workResourcesProvider() || []) : []
        const remoteWork = binding
          ? { resources: clone(binding.resources || []), ...(binding.flow ? { flow: clone(binding.flow) } : {}) }
          : { ...(offer.work && typeof offer.work === 'object' ? offer.work : {}), resources: mergeWorkResources(offer.work?.resources, localResources) }
        if (binding) {
          record.spec.work = clone(remoteWork)
          record.spec.selectedWorkflow = { nodeId: this.nodeId, workflowId: binding.workflowId, workflowName: binding.workflowName, revision: Number(binding.revision) || 0, selectedBy: offer.workflowName ? 'task' : 'node' }
          record.spec.workflowMatched = true
          record.spec.matchedWorkflowId = binding.workflowId
          record.spec.matchedWorkflowName = binding.workflowName
          await writeJsonAtomic(join(dir, 'task.json'), record.spec)
        }
        const report = await this.workRunner(this.workInputFor({ spec: { taskId: offer.taskId, title: offer.title, description: offer.description, sourceNodeId, workflowName: typeof offer.workflowName === 'string' ? offer.workflowName : null, createdAt: offer.createdAt, work: remoteWork, selectedWorkflow: record.spec.selectedWorkflow || null, ...candidateFitFlags(offer) }, state: record.state }, { workspaceDir, deliverablesDir, deadlineAt: offer.expiresAt, inputs }))
        summary = String(report?.summary ?? '').trim().slice(0, 40000) || '任务已完成。'
        artifacts = await this.uploadRemoteArtifacts(sourceBase, offer, grant, attemptToken, dir, workspaceDir, report?.artifacts)
        if (artifacts.length) {
          record.spec.files = mergeFileEntries(record.spec.files, artifacts.map(file => ({ ...file, storedName: file.fileId })))
          await writeJsonAtomic(join(dir, 'task.json'), record.spec)
        }
      } else if (offer.workflow === 'fail') throw Object.assign(new Error('按任务要求模拟执行失败'), { code: 'EXECUTION_FAILED' })
      else throw Object.assign(new Error(`执行节点不支持工作流 ${offer.workflow}`), { code: 'UNSUPPORTED_WORKFLOW' })
      await setRemoteState({ status: 'succeeded', result: { summary, artifacts }, error: null })
      await this.postJson(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/result`, { offerId: offer.offerId, attemptId: grant.attemptId, nodeId: this.nodeId, status: 'succeeded', summary, artifacts }, 5000, attemptToken)
    } catch (error) {
      const failure = { code: errorCode(error), message: String(error?.message ?? error) }
      await setRemoteState({ status: 'failed', error: failure }).catch(() => {})
      await this.postJson(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/result`, { offerId: offer.offerId, attemptId: grant.attemptId, nodeId: this.nodeId, status: 'failed', code: failure.code, message: failure.message }, 5000, attemptToken).catch(() => {})
    }
  }
  async handleAccept(taskId, body = {}) {
    const record = this.taskRecord(taskId); const attempt = record.state.attempt
    if (!attempt || attempt.offerId !== body.offerId || attempt.attemptId !== body.attemptId) throw Object.assign(new Error('任务邀请或尝试不匹配'), { code: 'OFFER_NOT_ACTIVE', status: 409 })
    if (pastDeadline(attempt.expiresAt)) { await this.expireAttempt(taskId, attempt.attemptId); throw Object.assign(new Error('任务邀请已过期'), { code: 'OFFER_EXPIRED', status: 409 }) }
    if (attempt.grantedNodeId) throw Object.assign(new Error('任务已授予节点'), { code: 'ALREADY_GRANTED', status: 409 })
    const nodeId = String(body.nodeId ?? '').trim()
    if (!UUID_RE.test(nodeId) || nodeId === this.nodeId) throw Object.assign(new Error('候选节点身份无效'), { code: 'PEER_IDENTITY_INVALID', status: 400 })
    this.assertNodeNotBlocked(nodeId)
    const candidateBase = normalizeBaseUrl(body.baseUrl)
    if (!candidateBase) throw Object.assign(new Error('候选节点缺少访问地址'), { code: 'PEER_BASE_URL_REQUIRED', status: 400 })
    if (!isSecret(body.peerToken)) throw Object.assign(new Error('候选节点缺少关联凭据'), { code: 'PEER_CREDENTIAL_REQUIRED', status: 400 })
    if (record.spec.targetNodeId && nodeId !== record.spec.targetNodeId) throw Object.assign(new Error('任务已定向到其他节点，候选不符合定向要求。'), { code: 'TARGET_MISMATCH', status: 409 })
    let binding = null
    if (record.spec.workflowName) {
      const candidateBinding = body.binding && typeof body.binding === 'object' ? body.binding : null
      if (!candidateBinding || String(candidateBinding.workflowName || '') !== record.spec.workflowName) throw Object.assign(new Error('候选节点没有满足任务要求的工作流绑定。'), { code: 'WORKFLOW_BINDING_REQUIRED', status: 409 })
      const workflowId = typeof candidateBinding.workflowId === 'string' ? candidateBinding.workflowId.trim() : ''
      if (!workflowId || workflowId.length > 100) throw Object.assign(new Error('候选节点的工作流绑定无效。'), { code: 'WORKFLOW_BINDING_INVALID', status: 400 })
      binding = { workflowId, workflowName: record.spec.workflowName, revision: Number(candidateBinding.revision) || 0 }
    } else if (body.binding && typeof body.binding === 'object') {
      const workflowId = typeof body.binding.workflowId === 'string' ? body.binding.workflowId.trim() : ''
      if (workflowId && workflowId.length <= 100) binding = { workflowId, workflowName: String(body.binding.workflowName || ''), revision: Number(body.binding.revision) || 0 }
    }
    return this.queueAcceptCandidate(taskId, attempt, { nodeId, baseUrl: candidateBase, peerToken: body.peerToken, selfChecked: body.selfChecked === true, binding, ...parseCandidateFlags(body) })
  }
  queueAcceptCandidate(taskId, attempt, candidate) {
    let resolveCandidate; let rejectCandidate
    candidate.promise = new Promise((resolvePromise, rejectPromise) => { resolveCandidate = resolvePromise; rejectCandidate = rejectPromise })
    candidate.resolve = resolveCandidate; candidate.reject = rejectCandidate
    const key = taskId + ':' + attempt.attemptId
    let queue = this.pendingAccepts.get(key)
    if (queue && queue.settled) {
      candidate.reject(queue.settlement || Object.assign(new Error('任务已授予节点'), { code: 'ALREADY_GRANTED', status: 409 }))
      return candidate.promise
    }
    if (!queue) { queue = { candidates: [], settled: false, settlement: null }; this.pendingAccepts.set(key, queue) }
    queue.candidates.push(candidate)
    if (Date.now() >= Date.parse(attempt.selectionDeadline)) this.settleAcceptQueue(taskId, attempt, queue)
    return candidate.promise
  }
  settleAcceptQueue(taskId, attempt, queue) {
    if (queue.settled) return
    const current = this.tasks.get(taskId)
    if (!current || current.state.attempt?.attemptId !== attempt.attemptId || TERMINAL.has(current.state.status)) {
      this.discardPendingAccepts(taskId, attempt.attemptId, Object.assign(new Error('任务状态已变化，任务接受被取消'), { code: 'TASK_TERMINAL', status: 409 }))
      return
    }
    if (pastDeadline(attempt.expiresAt)) { void this.expireAttempt(taskId, attempt.attemptId); return }
    queue.settled = true
    this.pendingAccepts.delete(taskId + ':' + attempt.attemptId)
    const chosen = queue.candidates.find(item => item.selfChecked) || queue.candidates[0]
    this.grantAcceptance(taskId, attempt, chosen).then(result => {
      chosen.resolve(result)
      const rejected = Object.assign(new Error('任务已授予节点'), { code: 'ALREADY_GRANTED', status: 409 })
      for (const item of queue.candidates) if (item !== chosen) item.reject(rejected)
    }).catch(error => {
      for (const item of queue.candidates) item.reject(error)
    })
  }
  async grantAcceptance(taskId, attempt, candidate) {
    this.clearTaskTimer(taskId)
    const grantedAt = nowIso()
    const attemptToken = randomBytes(32).toString('base64url')
    const peerToken = randomBytes(32).toString('base64url')
    const record = this.taskRecord(taskId)
    record.state.attempt = { ...attempt, status: 'granted', grantedNodeId: candidate.nodeId, grantedBaseUrl: candidate.baseUrl, grantedAt, candidateNodeId: candidate.nodeId, candidateSelfChecked: candidate.selfChecked, attemptTokenHash: secretHash(attemptToken) }
    record.spec.selfChecked = candidate.selfChecked === true
    if (candidate.workflowMatched !== undefined) record.spec.workflowMatched = candidate.workflowMatched
    if (candidate.matchedWorkflowId !== undefined) record.spec.matchedWorkflowId = candidate.matchedWorkflowId
    if (candidate.matchedWorkflowName !== undefined) record.spec.matchedWorkflowName = candidate.matchedWorkflowName
    if (candidate.binding) {
      record.spec.selectedWorkflow = { nodeId: candidate.nodeId, workflowId: candidate.binding.workflowId, workflowName: candidate.binding.workflowName, revision: candidate.binding.revision, selectedBy: record.spec.workflowName ? 'task' : 'node' }
      record.spec.workflowMatched = true
      record.spec.matchedWorkflowId = candidate.binding.workflowId
      record.spec.matchedWorkflowName = candidate.binding.workflowName
    }
    record.state.status = 'running'; record.state.startedAt = grantedAt; record.state.updatedAt = grantedAt
    this.setTaskTimer(taskId, 'execute', setTimeout(() => { void this.expireGrantedTask(taskId, attempt.attemptId) }, Math.max(20, Date.parse(attempt.expiresAt) - Date.now() + 50)))
    await this.setOutboundCredential(candidate.nodeId, candidate.peerToken)
    await this.setInboundCredential(candidate.nodeId, peerToken)
    await this.upsertPeer({ nodeId: candidate.nodeId, baseUrl: candidate.baseUrl, source: 'dynamic', online: true })
    await this.saveTask(taskId)
    return { ok: true, grant: { taskId, attemptId: attempt.attemptId, grantedAt, expiresAt: attempt.expiresAt, attemptToken, peerToken } }
  }
  discardPendingAccepts(taskId, attemptId, error) {
    const key = taskId + ':' + attemptId
    const queue = this.pendingAccepts.get(key)
    if (!queue) return
    queue.settled = true; queue.settlement = error
    this.pendingAccepts.delete(key)
    for (const candidate of queue.candidates) candidate.reject(error)
  }
  async expireGrantedTask(taskId, attemptId) {
    const record = this.tasks.get(taskId)
    if (!record || record.state.attempt?.attemptId !== attemptId || TERMINAL.has(record.state.status)) return
    await this.setTaskState(taskId, { status: 'failed', error: { code: 'EXECUTION_TIMEOUT', message: '已授予任务在截止时间前没有返回结果。', phase: 'execute', retryable: true } })
  }
  async handleResult(taskId, body = {}) {
    const record = this.taskRecord(taskId); const attempt = record.state.attempt
    if (!attempt || attempt.attemptId !== body.attemptId || attempt.grantedNodeId !== body.nodeId) throw Object.assign(new Error('结果与当前授予不匹配'), { code: 'RESULT_NOT_GRANTED', status: 409 })
    this.assertNodeNotBlocked(attempt.grantedNodeId)
    if (TERMINAL.has(record.state.status)) { if (record.state.status === 'succeeded' && record.state.result) return { ok: true, idempotent: true }; throw Object.assign(new Error('任务已终止'), { code: 'TASK_TERMINAL', status: 409 }) }
    this.clearTaskTimer(taskId)
    if (body.status === 'failed') {
      await this.setTaskState(taskId, { status: 'failed', error: { code: String(body.code || 'EXECUTION_FAILED'), message: String(body.message || '执行节点返回失败'), phase: 'execute', retryable: false } })
      return { ok: true }
    }
    const artifacts = Array.isArray(body.artifacts) ? body.artifacts : []
    for (const artifact of artifacts) {
      const stored = record.spec.files.find(file => file.fileId === artifact?.fileId && file.role === 'output')
      if (!stored) throw Object.assign(new Error('结果引用了不存在的产物'), { code: 'RESULT_ARTIFACT_MISSING', status: 409 })
      if ((artifact.size !== undefined && Number(artifact.size) !== stored.size) || (artifact.sha256 && artifact.sha256 !== stored.sha256)) throw Object.assign(new Error('结果产物清单与已上传文件不一致'), { code: 'RESULT_ARTIFACT_MISMATCH', status: 409 })
    }
    await this.setTaskState(taskId, { status: 'succeeded', result: { summary: String(body.summary ?? ''), kind: artifacts.length ? 'files' : 'text', artifacts: clone(artifacts) }, error: null })
    return { ok: true }
  }
  async sendDiagnosticRejection(offer, code, message) {
    const sourceBase = normalizeBaseUrl(offer.source?.baseUrl || ''); if (!sourceBase) return
    try {
      await this.postJson(`${sourceBase}/api/node/v1/tasks/${offer.taskId}/reject`, { offerId: offer.offerId, attemptId: offer.attemptId, nodeId: this.nodeId, code: String(code || 'NO_ALLOWED_ACTION'), message: String(message || '').slice(0, 400) }, 5000, offer.offerToken)
    } catch (error) { this.logger.warn?.(`[node] 向源节点发送诊断性拒绝失败：${error?.message || error}`) }
  }
  async handleDiagnosticRejection(taskId, body = {}) {
    const record = this.tasks.get(String(taskId))
    const attempt = record?.state?.attempt
    if (!attempt || String(attempt.offerId) !== String(body.offerId || '') || String(attempt.attemptId) !== String(body.attemptId || '')) throw Object.assign(new Error('拒绝与当前任务邀请不匹配'), { code: 'OFFER_NOT_ACTIVE', status: 409 })
    const nodeId = String(body.nodeId ?? '').trim()
    if (!UUID_RE.test(nodeId)) throw Object.assign(new Error('拒绝节点身份无效'), { code: 'PEER_IDENTITY_INVALID', status: 400 })
    this.assertNodeNotBlocked(nodeId)
    this.logger.warn?.(`[node] 节点 ${nodeId} 诊断性拒绝任务邀请：${String(body.code || 'NO_ALLOWED_ACTION')} ${String(body.message || '')}`.slice(0, 500))
    record.state.attempt = { ...attempt, diagnosticRejections: [...(Array.isArray(attempt.diagnosticRejections) ? attempt.diagnosticRejections : []), { nodeId, code: String(body.code || 'NO_ALLOWED_ACTION').slice(0, 120), message: String(body.message || '').slice(0, 400), at: nowIso() }].slice(-100) }
    await this.saveTask(String(taskId)).catch(() => {})
    return { ok: true }
  }
  async addFile(taskId, { name, mediaType = 'application/octet-stream', role = 'input', data, fileId = randomUUID(), expectedSha256 } = {}) {
    return this.saveFileStream(taskId, { fileId, name, mediaType, role, stream: Readable.from([Buffer.isBuffer(data) ? data : Buffer.from(data ?? '')]), expectedSha256 })
  }
  async saveFileStream(taskId, { fileId = randomUUID(), name, mediaType = 'application/octet-stream', role = 'input', stream, maxBytes, expectedSha256 } = {}) {
    if (!['input','output'].includes(role)) throw Object.assign(new Error('文件角色无效'), { code: 'BAD_FILE_ROLE', status: 400 })
    if (!UUID_RE.test(String(fileId))) throw Object.assign(new Error('文件 ID 无效'), { code: 'BAD_FILE_ID', status: 400 })
    const record = this.taskRecord(taskId); const displayName = displayFileName(name)
    const targetDir = join(this.taskDir(taskId), role); const storedName = `${fileId}${storedExtension(displayName)}`
    const target = assertInside(targetDir, join(targetDir, storedName)); const tmpDir = join(this.taskDir(taskId), 'tmp')
    await mkdir(tmpDir, { recursive: true }); const tmp = join(tmpDir, `${fileId}-${randomUUID()}.part`)
    const limit = asPositiveInt(maxBytes, this.configData.maxFileBytes, 1, 17179869184)
    const hash = createHash('sha256'); let size = 0; let handle
    try {
      handle = await open(tmp, 'w')
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += buffer.length
        if (size > limit) throw Object.assign(new Error(`文件超过限制 ${limit} 字节`), { code: 'FILE_TOO_LARGE', status: 413 })
        hash.update(buffer); await handle.write(buffer)
      }
      await handle.close(); handle = null
    } catch (error) { if (handle) await handle.close().catch(() => {}); await rm(tmp, { force: true }).catch(() => {}); throw error }
    const digest = hash.digest('hex')
    if (expectedSha256 && String(expectedSha256).toLowerCase() !== digest) { await rm(tmp, { force: true }).catch(() => {}); throw Object.assign(new Error('文件摘要不匹配'), { code: 'FILE_HASH_MISMATCH', status: 400 }) }
    const existing = record.spec.files.find(file => file.fileId === fileId)
    if (existing) {
      if (existing.sha256 !== digest || existing.size !== size) { await rm(tmp, { force: true }).catch(() => {}); throw Object.assign(new Error('相同文件 ID 已存在不同内容'), { code: 'FILE_CONFLICT', status: 409 }) }
      await rm(tmp, { force: true }).catch(() => {}); return this.publicFile(existing)
    }
    await rename(tmp, target)
    const file = { fileId, name: displayName, mediaType: String(mediaType || 'application/octet-stream').slice(0,160), role, size, sha256: digest, storedName, createdAt: nowIso() }
    record.spec.files.push(file); await this.saveTask(taskId); return this.publicFile(file)
  }
  publicFile(file) { return { fileId: file.fileId, name: file.name, mediaType: file.mediaType, role: file.role, size: file.size, sha256: file.sha256, createdAt: file.createdAt } }
  getFile(taskId, fileId) {
    const local = this.tasks.get(String(taskId)); const remote = this.remoteTasks.get(String(taskId))
    const record = local || remote; if (!record) throw Object.assign(new Error('任务不存在'), { code: 'TASK_NOT_FOUND', status: 404 })
    const file = record.spec.files.find(item => item.fileId === fileId)
    if (!file) throw Object.assign(new Error('文件不存在'), { code: 'FILE_NOT_FOUND', status: 404 })
    if (!local) {
      const dir = join(remote.dir, file.role === 'output' ? 'output' : 'input')
      return { ...this.publicFile(file), path: assertInside(dir, join(dir, file.storedName || file.fileId)) }
    }
    const dir = join(this.taskDir(taskId), file.role === 'output' ? 'output' : 'input')
    return { ...this.publicFile(file), path: assertInside(dir, join(dir, file.storedName)) }
  }
  assertUploadGrant(taskId, attemptId, nodeId) {
    const record = this.taskRecord(taskId); const attempt = record.state.attempt
    if (!attempt || attempt.attemptId !== attemptId || attempt.grantedNodeId !== nodeId || record.state.status !== 'running') throw Object.assign(new Error('当前节点没有该尝试的文件上传权限'), { code: 'UPLOAD_NOT_GRANTED', status: 409 })
    return attempt
  }
  peerFilePath(nodeId) { return join(this.peersDir, `${createHash('sha256').update(String(nodeId)).digest('hex')}.json`) }
  peerCredentialRef(direction, nodeId) { return `node-peer-${direction}-${createHash('sha256').update(String(nodeId)).digest('hex')}` }
  listPeers() { return [...this.peers.values()].sort((a,b) => String(a.nodeId).localeCompare(String(b.nodeId))).map(clone) }
  async peersView() {
    const peers = []
    for (const peer of this.listPeers()) {
      peers.push({ ...peer, credentialConfigured: Boolean(await this.getOutboundCredential(peer.nodeId)), inboundCredentialConfigured: Boolean(await this.getInboundCredential(peer.nodeId)) })
    }
    return peers
  }
  async taskWorkflowCatalog() {
    const localEntries = []
    if (typeof this.discoveryProvider === 'function') {
      let provided = null
      try { provided = await this.discoveryProvider({ callerNodeId: this.nodeId }) } catch { provided = null }
      const source = provided && typeof provided === 'object' && !Array.isArray(provided) ? provided : {}
      const node = source.node && typeof source.node === 'object' && !Array.isArray(source.node) ? source.node : {}
      const nodeName = catalogText(node.name, CATALOG_NODE_NAME_LIMIT)
      const nodeDescription = catalogText(node.description, CATALOG_NODE_DESCRIPTION_LIMIT)
      for (const item of Array.isArray(source.workflows) ? source.workflows : []) {
        const workflowName = catalogText(item?.name, CATALOG_WORKFLOW_NAME_LIMIT)
        if (!workflowName) continue
        localEntries.push({
          nodeId: this.nodeId,
          nodeName,
          nodeDescription,
          local: true,
          online: true,
          workflowName,
          description: catalogText(item?.description, CATALOG_WORKFLOW_DESCRIPTION_LIMIT),
          revision: catalogRevision(item?.revision),
          selfChecked: item?.selfChecked === true,
          taskPromptTemplate: catalogTemplate(item?.taskPromptTemplate),
          lastConnectedAt: null,
          discoveryFetchedAt: null,
        })
      }
    }
    const remoteEntries = []
    for (const peer of this.listPeers()) {
      const discovery = peer.discovery && typeof peer.discovery === 'object' && !Array.isArray(peer.discovery) ? peer.discovery : null
      if (!discovery) continue
      const nodeName = catalogText(discovery.name, CATALOG_NODE_NAME_LIMIT)
      const nodeDescription = catalogText(discovery.description, CATALOG_NODE_DESCRIPTION_LIMIT)
      const lastConnectedAt = catalogTime(peer.lastConnectedAt)
      const discoveryFetchedAt = catalogTime(discovery.fetchedAt)
      for (const item of Array.isArray(discovery.workflows) ? discovery.workflows : []) {
        const workflowName = catalogText(item?.name, CATALOG_WORKFLOW_NAME_LIMIT)
        if (!workflowName) continue
        remoteEntries.push({
          nodeId: String(peer.nodeId ?? ''),
          nodeName,
          nodeDescription,
          local: false,
          online: peer.online === true,
          workflowName,
          description: catalogText(item?.description, CATALOG_WORKFLOW_DESCRIPTION_LIMIT),
          revision: catalogRevision(item?.revision),
          selfChecked: item?.selfChecked === true,
          taskPromptTemplate: catalogTemplate(item?.taskPromptTemplate),
          lastConnectedAt,
          discoveryFetchedAt,
        })
      }
    }
    localEntries.sort((a, b) => a.workflowName.localeCompare(b.workflowName))
    remoteEntries.sort((a, b) => a.nodeName.localeCompare(b.nodeName) || a.nodeId.localeCompare(b.nodeId) || a.workflowName.localeCompare(b.workflowName))
    return { localNodeId: this.nodeId, workflows: [...localEntries, ...remoteEntries] }
  }
  async getLinkToken() { return this.secretStore?.get?.(LINK_TOKEN_REF).catch(() => undefined) }
  async verifyLinkToken(token) { return isSecret(token) && sameSecret(token, await this.getLinkToken()) }
  async getOutboundCredential(nodeId) { return this.secretStore?.get?.(this.peerCredentialRef('out', nodeId)).catch(() => undefined) }
  async getInboundCredential(nodeId) { return this.secretStore?.get?.(this.peerCredentialRef('in', nodeId)).catch(() => undefined) }
  async setOutboundCredential(nodeId, token) {
    if (!isSecret(token)) throw bad('PEER_CREDENTIAL_INVALID', '节点关联凭据无效。')
    if (!this.secretStore?.set) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能保存节点关联凭据。', 503)
    await this.secretStore.set(this.peerCredentialRef('out', nodeId), token)
  }
  async setInboundCredential(nodeId, token) {
    if (!isSecret(token)) throw bad('PEER_CREDENTIAL_INVALID', '节点关联凭据无效。')
    if (!this.secretStore?.set) throw bad('SECRET_STORE_UNAVAILABLE', 'DSH 凭据服务不可用，不能保存节点关联凭据。', 503)
    await this.secretStore.set(this.peerCredentialRef('in', nodeId), token)
  }
  async authenticatePeerCredential(token, nodeId = '') {
    if (!isSecret(token)) return null
    for (const id of this.peers.keys()) {
      const expected = await this.getInboundCredential(id)
      if (expected && sameSecret(token, expected)) return id
    }
    return null
  }
  async checkOfferCredential(taskId, attemptId, token) {
    const record = this.tasks.get(String(taskId)); const attempt = record?.state?.attempt
    if (!attempt || attempt.attemptId !== attemptId || !sameSecretHash(token, attempt.offerTokenHash)) return { ok: false, status: 401, code: 'NODE_AUTH_INVALID', message: '任务邀请凭据无效。' }
    if (TERMINAL.has(record.state.status) || pastDeadline(attempt.expiresAt)) return { ok: false, status: 403, code: 'OFFER_CREDENTIAL_EXPIRED', message: '任务邀请凭据已过期。' }
    return { ok: true }
  }
  async checkAttemptCredential(taskId, token) {
    const record = this.tasks.get(String(taskId)); const attempt = record?.state?.attempt
    if (!attempt || !sameSecretHash(token, attempt.attemptTokenHash)) return { ok: false, status: 401, code: 'NODE_AUTH_INVALID', message: '任务回源凭据无效。' }
    if (TERMINAL.has(record.state.status) || pastDeadline(attempt.expiresAt)) return { ok: false, status: 403, code: 'ATTEMPT_CREDENTIAL_EXPIRED', message: '任务回源凭据已过期。' }
    return { ok: true, attemptId: attempt.attemptId, grantedNodeId: attempt.grantedNodeId }
  }
  async upsertPeer({ nodeId, baseUrl, source = 'manual', online = true, lastError = null, discovery, discoveryError } = {}) {
    const id = String(nodeId ?? '').trim(); if (!id || id === this.nodeId) return null
    const url = baseUrl ? normalizeBaseUrl(baseUrl) : ''; const existing = this.peers.get(id); const now = nowIso()
    const peer = { schemaVersion: 1, nodeId: id, baseUrl: url || existing?.baseUrl || '', source: existing?.source === 'manual' ? 'manual' : source, online: online === true, firstLinkedAt: existing?.firstLinkedAt || now, lastConnectedAt: online ? now : existing?.lastConnectedAt || null, lastAttemptAt: now, lastError: online ? null : (lastError ? String(lastError).slice(0, 500) : existing?.lastError || null), discovery: discovery !== undefined ? discovery : existing?.discovery ?? null, discoveryError: discoveryError !== undefined ? discoveryError : existing?.discoveryError ?? null }
    this.peers.set(id, peer); await writeJsonAtomic(this.peerFilePath(id), peer); return clone(peer)
  }
  async handlePeerJoin(payload = {}, { remoteIp = '' } = {}) {
    const id = String(payload.nodeId ?? '').trim()
    if (!UUID_RE.test(id)) throw bad('PEER_IDENTITY_INVALID', '发起关联的节点身份无效。')
    if (id === this.nodeId) throw bad('SELF_PEER', '不能关联本节点。')
    const url = normalizeBaseUrl(payload.baseUrl)
    if (!url) throw bad('PEER_BASE_URL_REQUIRED', '发起关联的节点缺少访问地址。')
    if (!isSecret(payload.peerToken)) throw bad('PEER_CREDENTIAL_REQUIRED', '发起关联的节点缺少关联凭据。')
    if (Number(payload.protocolVersion) !== PROTOCOL_VERSION) throw bad('PEER_PROTOCOL_MISMATCH', '节点协议版本不一致。')
    if (this.isIpBlocked(remoteIp)) throw bad('NODE_BLOCKED', '当前来源已被本节点屏蔽。', 403)
    this.assertNodeNotBlocked(id)
    const peerToken = randomBytes(32).toString('base64url')
    await this.setOutboundCredential(id, payload.peerToken)
    await this.setInboundCredential(id, peerToken)
    await this.upsertPeer({ nodeId: id, baseUrl: url, source: 'manual', online: true })
    return { ok: true, nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, protocolVersion: PROTOCOL_VERSION, peerToken }
  }
  async addPeer(baseUrl, linkToken = '', { source = 'manual' } = {}) {
    const url = normalizeBaseUrl(baseUrl)
    if (!url) throw bad('BAD_PEER_URL', '节点地址不能为空。')
    if (!isSecret(linkToken)) throw bad('PEER_LINK_TOKEN_REQUIRED', '需要对方节点的互联口令。')
    const peerToken = randomBytes(32).toString('base64url')
    let response
    try {
      response = await this.fetchImpl(`${url}/api/node/v1/peers/join`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${linkToken}` },
        body: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, peerToken }),
        signal: AbortSignal.timeout(5000),
      })
    } catch (error) { throw bad('PEER_JOIN_FAILED', `关联对方节点失败：${errorMessage(error)}`, 502) }
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (response.status === 401) throw bad('PEER_AUTH_FAILED', '对方节点互联口令无效。', 401)
      throw bad(data?.error?.code || 'PEER_JOIN_FAILED', data?.error?.message || `关联对方节点失败：HTTP ${response.status}`, response.status || 502)
    }
    if (Number(data.protocolVersion) !== PROTOCOL_VERSION) throw bad('PEER_PROTOCOL_MISMATCH', '对方节点协议版本不一致。', 409)
    if (!UUID_RE.test(String(data.nodeId || '')) || !isSecret(data.peerToken)) throw bad('PEER_IDENTITY_INVALID', '对方节点返回的身份或关联凭据无效。', 502)
    if (data.nodeId === this.nodeId) throw bad('SELF_PEER', '不能关联本节点。')
    const remoteBase = normalizeBaseUrl(data.baseUrl || url) || url
    await this.setInboundCredential(data.nodeId, peerToken)
    await this.setOutboundCredential(data.nodeId, data.peerToken)
    await this.upsertPeer({ nodeId: data.nodeId, baseUrl: remoteBase, source, online: true })
    try { await this.exchangePeerDiscovery(data.nodeId) } catch {}
    return clone(this.peers.get(data.nodeId))
  }
  async testPeer(nodeId) {
    const id = String(nodeId ?? ''); const peer = this.peers.get(id)
    if (!peer) throw bad('PEER_NOT_FOUND', '节点关联不存在。', 404)
    if (!peer.baseUrl) return this.upsertPeer({ ...peer, source: peer.source, online: false, lastError: '关联节点缺少访问地址' })
    const token = await this.getOutboundCredential(id)
    if (!token) return this.upsertPeer({ ...peer, source: peer.source, online: false, lastError: '缺少该节点的关联凭据' })
    try {
      const response = await this.fetchImpl(`${peer.baseUrl}/api/node/v1/identity`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const identity = await response.json(); if (identity?.nodeId !== id) throw new Error('节点身份不匹配')
      if (Number(identity?.protocolVersion) !== PROTOCOL_VERSION) throw new Error('节点协议版本不一致')
      const normalized = normalizeDiscovery({ ...identity, protocolVersion: identity.protocolVersion })
      const discovery = normalized ? { ...normalized, fetchedAt: nowIso() } : peer.discovery ?? null
      const discoveryError = normalized ? null : '发现信息无效，未能更新节点发现。'
      return await this.upsertPeer({ ...peer, source: peer.source, online: true, discovery, discoveryError })
    } catch (error) {
      this.logger.warn?.(`[node] 测试节点 ${id} 失败：${errorMessage(error)}`)
      return await this.upsertPeer({ ...peer, source: peer.source, online: false, lastError: errorMessage(error) })
    }
  }
  async reconnectPeers() {
    const results = []
    for (const peer of this.listPeers()) results.push(await this.testPeer(peer.nodeId))
    return results
  }
  async removePeer(nodeId) {
    const id = String(nodeId ?? ''); if (!this.peers.has(id)) throw bad('PEER_NOT_FOUND', '节点关联不存在。', 404)
    this.peers.delete(id); await rm(this.peerFilePath(id), { force: true })
    if (this.secretStore?.remove) await Promise.all([
      this.secretStore.remove(this.peerCredentialRef('in', id)),
      this.secretStore.remove(this.peerCredentialRef('out', id)),
    ])
    return { ok: true }
  }
  listBlocks() { return { blocks: clone(this.blocks) } }
  async addBlock(input = {}) {
    const target = normalizeBlockTarget(input)
    if (!target) throw bad('BLOCK_TARGET_INVALID', '屏蔽对象无效：kind 只能是 ip 或 nodeId，value 必须是合法 IP 或节点 ID。')
    if (target.kind === 'nodeId' && target.value === String(this.nodeId).toLowerCase()) throw bad('BLOCK_SELF', '不能屏蔽本节点。')
    if (this.blocks.some(entry => entry.kind === target.kind && entry.value === target.value)) throw bad('BLOCK_ALREADY_EXISTS', '该屏蔽条目已存在。', 409)
    const block = { ...target, createdAt: nowIso() }
    this.blocks.push(block); await this.saveBlocks()
    return { block: clone(block), blocks: clone(this.blocks) }
  }
  async removeBlock(input = {}) {
    const target = normalizeBlockTarget(input)
    if (!target) throw bad('BLOCK_TARGET_INVALID', '屏蔽对象无效：kind 只能是 ip 或 nodeId，value 必须是合法 IP 或节点 ID。')
    const index = this.blocks.findIndex(entry => entry.kind === target.kind && entry.value === target.value)
    if (index < 0) throw bad('BLOCK_NOT_FOUND', '屏蔽条目不存在。', 404)
    this.blocks.splice(index, 1); await this.saveBlocks()
    return { ok: true, blocks: clone(this.blocks) }
  }
  isIpBlocked(remoteAddress) {
    const ip = normalizeIp(remoteAddress)
    if (!ip) return false
    return this.blocks.some(entry => entry.kind === 'ip' && entry.value === ip)
  }
  isNodeIdBlocked(nodeId) {
    const id = String(nodeId ?? '').trim().toLowerCase()
    if (!id) return false
    return this.blocks.some(entry => entry.kind === 'nodeId' && entry.value === id)
  }
  assertNodeNotBlocked(nodeId) {
    if (this.isNodeIdBlocked(nodeId)) throw bad('NODE_BLOCKED', '当前来源已被本节点屏蔽。', 403)
  }
  nodeSummaryFor(callerNodeId = '') {
    let provided = null
    if (typeof this.discoveryProvider === 'function') {
      try { provided = this.discoveryProvider({ callerNodeId: String(callerNodeId ?? '') }) } catch { provided = null }
    }
    const source = provided && typeof provided === 'object' ? provided : {}
    const node = source.node && typeof source.node === 'object' ? source.node : {}
    const generatedAt = nowIso()
    const raw = {
      nodeId: this.nodeId,
      baseUrl: this.configData.publicBaseUrl,
      protocolVersion: PROTOCOL_VERSION,
      name: typeof node.name === 'string' ? node.name : '',
      description: typeof node.description === 'string' ? node.description : '',
      workflows: Array.isArray(source.workflows) ? source.workflows : [],
      generatedAt,
    }
    const normalized = normalizeDiscovery(raw)
    if (!normalized) return { name: '', description: '', workflows: [], generatedAt }
    return { name: normalized.name, description: normalized.description, workflows: normalized.workflows, generatedAt: normalized.generatedAt }
  }
  async handleDiscovery(payload = {}, { callerNodeId = '' } = {}) {
    if (Number(payload?.protocolVersion) !== PROTOCOL_VERSION) throw bad('PEER_PROTOCOL_MISMATCH', '节点协议版本不一致。')
    const discovery = normalizeDiscovery(payload?.discovery)
    if (!discovery) throw bad('BAD_DISCOVERY', '发现信息无效。')
    const caller = String(callerNodeId ?? '').trim().toLowerCase()
    if (!caller || discovery.nodeId !== caller) throw bad('DISCOVERY_NODE_MISMATCH', '发现信息与认证节点不一致。')
    this.assertNodeNotBlocked(caller)
    const existing = this.peers.get(caller)
    if (existing) {
      const next = { ...existing, discovery: { ...discovery, fetchedAt: nowIso() }, discoveryError: null }
      this.peers.set(caller, next)
      await writeJsonAtomic(this.peerFilePath(caller), next)
    }
    return { ok: true, protocolVersion: PROTOCOL_VERSION, nodeId: this.nodeId, discovery: { nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, protocolVersion: PROTOCOL_VERSION, ...this.nodeSummaryFor(caller) } }
  }
  async setPeerDiscovery(nodeId, discovery) {
    const id = String(nodeId ?? ''); const peer = this.peers.get(id); if (!peer) return
    const next = { ...peer, discovery, discoveryError: null }
    this.peers.set(id, next); await writeJsonAtomic(this.peerFilePath(id), next)
  }
  async setPeerDiscoveryError(nodeId, message) {
    const id = String(nodeId ?? ''); const peer = this.peers.get(id); if (!peer) return
    const next = { ...peer, discoveryError: String(message || '发现信息交换失败').slice(0, 500) }
    this.peers.set(id, next); await writeJsonAtomic(this.peerFilePath(id), next)
  }
  async exchangePeerDiscovery(nodeId) {
    const id = String(nodeId ?? '')
    const peer = this.peers.get(id)
    if (!peer) throw bad('PEER_NOT_FOUND', '节点关联不存在。', 404)
    if (!peer.baseUrl) throw bad('PEER_BASE_URL_REQUIRED', '关联节点缺少访问地址。', 409)
    const token = await this.getOutboundCredential(id)
    if (!token) throw bad('PEER_CREDENTIAL_MISSING', '缺少该节点的关联凭据。', 409)
    try {
      const discovery = { nodeId: this.nodeId, baseUrl: this.configData.publicBaseUrl, protocolVersion: PROTOCOL_VERSION, ...this.nodeSummaryFor(id) }
      const response = await this.fetchImpl(`${peer.baseUrl}/api/node/v1/discovery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-node-id': this.nodeId },
        body: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, discovery }),
        signal: AbortSignal.timeout(5000),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const error = new Error(body?.error?.message || `HTTP ${response.status}`)
        error.code = body?.error?.code || `HTTP_${response.status}`
        error.status = response.status
        throw error
      }
      if (Number(body?.protocolVersion) !== PROTOCOL_VERSION || String(body?.nodeId || '') !== id) throw bad('PEER_PROTOCOL_MISMATCH', '发现响应与节点不匹配。', 502)
      const normalized = normalizeDiscovery(body?.discovery)
      if (!normalized) throw bad('BAD_DISCOVERY', '对方节点返回的发现信息无效。', 502)
      if (normalized.nodeId !== id) throw bad('DISCOVERY_NODE_MISMATCH', '发现信息与节点身份不一致。', 502)
      await this.setPeerDiscovery(id, { ...normalized, fetchedAt: nowIso() })
      return clone(this.peers.get(id))
    } catch (error) {
      await this.setPeerDiscoveryError(id, errorMessage(error)).catch(() => {})
      throw error
    }
  }
  async discoverPeer(nodeId) {
    const id = String(nodeId ?? '')
    if (!this.peers.has(id)) throw bad('PEER_NOT_FOUND', '节点关联不存在。', 404)
    await this.exchangePeerDiscovery(id)
    return clone(this.peers.get(id))
  }
  async handleInboundMessage(message = {}) {
    const text = String(message.content ?? '').trim(); const qq = { appId: message.appId, scope: message.scope, targetId: message.targetId, senderId: message.senderId, replyTo: message.replyTo ?? null }
    if (/^(?:发起一次\s*)?dev[- ]worker\s*探测/i.test(text)) {
      const created = await this.createTask({ title: 'helloword', description: text, workflow: 'probe', probeReply: '好' }, { trigger: { kind: 'qq', qq } })
      const done = await this.waitForTask(created.taskId, { timeoutMs: 3000 }).catch(() => null)
      return { claimed: true, reply: done?.status === 'succeeded' ? `已受理，任务号 ${created.taskId}。探测回复：${done.result?.summary || '好'}` : `已受理，任务号 ${created.taskId}，当前状态：${done?.status || created.status}。` }
    }
    const query = /^(?:查询|查)?任务\s+([0-9a-f-]{36})$/i.exec(text)
    if (query) {
      const task = this.getTask(query[1]); if (!task) return { claimed: true, reply: `未找到任务 ${query[1]}` }
      return { claimed: true, reply: `任务 ${task.taskId}：${task.status}${task.result?.summary ? `，结果：${task.result.summary}` : ''}${task.error ? `，错误：${task.error.code}` : ''}` }
    }
    return { claimed: false }
  }
  async dispose() {
    for (const entry of this.timers.values()) for (const timer of Object.values(entry)) if (timer) clearTimeout(timer)
    this.timers.clear()
    const error = Object.assign(new Error('节点服务已关闭，待决任务接受被取消'), { code: 'NODE_SERVICE_DISPOSED', status: 503 })
    for (const queue of this.pendingAccepts.values()) {
      queue.settled = true; queue.settlement = error
      for (const candidate of queue.candidates) candidate.reject(error)
    }
    this.pendingAccepts.clear()
    const pendingWrites = [...this.taskWrites.values(), ...this.backgroundWrites]
    this.taskWrites.clear()
    await Promise.allSettled(pendingWrites)
    this.removeAllListeners()
  }
}
export { PROTOCOL_VERSION, DEFAULT_CONFIG }
