import { stat } from 'node:fs/promises'
import { triggerLabel } from './source.mjs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STATUS_VALUES = ['active', 'needs_info', 'succeeded', 'failed', 'cancelled']

const STATUS_LABELS = {
  queued: '排队中', dispatching: '分发中', running: '执行中', succeeded: '已完成', failed: '失败',
  cancelled: '已取消', needs_info: '需要补充',
}
const TYPE_LABELS = { node: '通用任务' }
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'needs_info'])

function text(value, max = 8000) {
  if (value === undefined || value === null) return ''
  return String(value).slice(0, max)
}

function statusGroup(status) {
  if (status === 'needs_info' || status === 'succeeded' || status === 'failed' || status === 'cancelled') return status
  return 'active'
}

function statusTone(group) {
  if (group === 'succeeded') return 'ok'
  if (group === 'failed' || group === 'cancelled') return 'bad'
  if (group === 'needs_info') return 'warn'
  return 'info'
}

function errorView(error) {
  if (!error) return null
  const code = text(error.code, 100)
  const message = text(error.message, 4000)
  if (!code && !message) return null
  return { code, message }
}

export function contentDisposition(name) {
  const ascii = String(name || 'file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(String(name || 'file'))}`
}

function notFound(code = 'TASK_NOT_FOUND', message = '任务不存在') {
  return Object.assign(new Error(message), { code, status: 404 })
}

function fileDownloadPath(taskId, key) {
  return `/api/tasks/${encodeURIComponent(taskId)}/files/${encodeURIComponent(key)}`
}

function nodeSummary(task) {
  const group = statusGroup(task.status)
  const summary = text(task.result?.summary || task.error?.message || '', 4000)
  const remote = task.origin === 'remote'
  const sourceNodeId = remote ? text(task.sourceNodeId || task.trigger?.peer?.nodeId || '', 80) : ''
  const sourceShort = sourceNodeId ? sourceNodeId.slice(0, 8) : '未知节点'
  const workflowText = task.workflow === 'work' ? '' : (task.workflowName || task.workflow || '')
  const workflowMatched = task.workflowMatched === true ? true : task.workflowMatched === false ? false : null
  const matchedWorkflowName = text(task.matchedWorkflowName, 200)
  const workflowMatchLabel = workflowMatched === true ? (matchedWorkflowName ? '工作流匹配 · ' + matchedWorkflowName : '工作流匹配') : workflowMatched === false ? '未匹配工作流' : ''
  const targetNodeId = text(task.targetNodeId, 80)
  const requestedWorkflowName = text(task.workflowName, 200)
  const selectedRaw = task.selectedWorkflow && typeof task.selectedWorkflow === 'object' && !Array.isArray(task.selectedWorkflow) ? task.selectedWorkflow : null
  const selectedWorkflow = selectedRaw ? {
    nodeId: text(selectedRaw.nodeId, 80),
    workflowId: text(selectedRaw.workflowId, 120),
    workflowName: text(selectedRaw.workflowName, 200),
    revision: selectedRaw.revision === null || selectedRaw.revision === undefined || !Number.isFinite(Number(selectedRaw.revision)) ? null : Number(selectedRaw.revision),
    selectedBy: text(selectedRaw.selectedBy, 120),
  } : null
  return {
    id: String(task.taskId),
    type: 'node',
    typeLabel: TYPE_LABELS.node,
    title: text(task.title || task.taskId, 500),
    subtitle: text(remote ? '来自节点 ' + sourceShort : workflowText, 120),
    status: String(task.status || 'unknown'),
    statusLabel: STATUS_LABELS[task.status] || String(task.status || '未知状态'),
    statusGroup: group,
    statusTone: statusTone(group),
    active: group === 'active',
    sourceLabel: remote ? '节点代执行 · 来源节点 ' + sourceShort : triggerLabel(task.trigger),
    origin: remote ? 'remote' : 'local',
    originLabel: remote ? '接收的远端任务' : '本机任务',
    ...(remote ? { sourceNodeId } : {}),
    summary,
    error: errorView(task.error),
    createdAt: task.createdAt || null,
    updatedAt: task.updatedAt || null,
    finishedAt: task.finishedAt || (TERMINAL.has(task.status) ? task.updatedAt || null : null),
    fileCount: Array.isArray(task.files) ? task.files.length : 0,
    selfChecked: task.selfChecked === true,
    workflowMatched,
    matchedWorkflowName,
    ...(workflowMatchLabel ? { workflowMatchLabel } : {}),
    ...(targetNodeId ? { targetNodeId } : {}),
    ...(requestedWorkflowName ? { requestedWorkflowName } : {}),
    ...(selectedWorkflow ? { selectedWorkflow } : {}),
  }
}

function nodeFiles(task) {
  return (Array.isArray(task.files) ? task.files : []).map(file => ({
    key: String(file.fileId),
    fileId: String(file.fileId),
    name: text(file.name || '文件', 250),
    kind: text(file.role || 'file', 80),
    role: text(file.role || 'file', 80),
    size: Number(file.size) || 0,
    sha256: text(file.sha256 || '', 128),
    mediaType: text(file.mediaType || 'application/octet-stream', 160),
    downloadPath: fileDownloadPath(task.taskId, file.fileId),
  }))
}

function nodeDetail(task) {
  const summary = nodeSummary(task)
  const remote = task.origin === 'remote'
  const sourceTaskUrl = remote && task.sourceBaseUrl ? String(task.sourceBaseUrl).replace(/\/+$/, '') + '/tasks/' + encodeURIComponent(task.taskId) : ''
  return {
    ...summary,
    description: text(task.description, 20000),
    workflow: text(task.workflowName || task.workflow || '', 80),
    mode: text(task.mode || 'local', 40),
    executionLabel: remote ? '本机代远端节点执行' : task.mode === 'network' ? '已转发给已关联节点执行' : '本机执行',
    ...(remote ? { sourceNodeId: summary.sourceNodeId, sourceTaskUrl } : {}),
    result: {
      summary: summary.summary,
      kind: text(task.result?.kind || '', 40),
    },
    files: nodeFiles(task),
  }
}

export class TaskCenter {
  constructor({ nodeService, logger = console } = {}) {
    if (!nodeService) throw new Error('TaskCenter 需要 nodeService')
    this.nodeService = nodeService
    this.logger = logger
  }

  async list({ q = '', type = 'all', status = 'all', limit = 200, offset = 0 } = {}) {
    const nodes = await this.nodeService.listTasks()
    const candidates = nodes.map(task => {
      const summary = nodeSummary(task)
      return {
        task: summary,
        haystack: [task.taskId, task.title, task.description, task.workflowName, task.workflow, task.mode, task.origin, task.sourceNodeId, task.result?.summary, task.error?.message, summary.matchedWorkflowName, summary.workflowMatchLabel, summary.targetNodeId, summary.requestedWorkflowName, summary.selectedWorkflow?.nodeId, summary.selectedWorkflow?.workflowName].filter(Boolean).join(' ').toLowerCase(),
      }
    })
    const counts = { total: candidates.length, byType: { all: candidates.length, node: candidates.length }, byStatus: { all: candidates.length } }
    for (const value of STATUS_VALUES) counts.byStatus[value] = 0
    for (const item of candidates) counts.byStatus[item.task.statusGroup]++
    const needle = String(q ?? '').trim().toLowerCase()
    const typeAllowed = type === 'all' || type === '' || type === 'node'
    const statusFilter = STATUS_VALUES.includes(status) ? status : ''
    const filtered = candidates
      .filter(item => !needle || item.haystack.includes(needle))
      .filter(() => typeAllowed)
      .filter(item => !statusFilter || item.task.statusGroup === statusFilter)
      .sort((a, b) => (Date.parse(b.task.createdAt) || 0) - (Date.parse(a.task.createdAt) || 0) || String(b.task.id).localeCompare(String(a.task.id)))
    const start = Number.isInteger(offset) && offset > 0 ? offset : 0
    const requested = Number(limit)
    const take = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 500) : 200
    return {
      tasks: filtered.slice(start, start + take).map(item => item.task),
      total: filtered.length,
      offset: start,
      limit: take,
      counts,
    }
  }

  async get(id) {
    const raw = String(id ?? '').trim()
    if (!UUID_RE.test(raw)) throw notFound('TASK_NOT_FOUND', '任务号无效或任务不存在')
    const task = this.nodeService.getTask(raw)
    if (!task) throw notFound()
    return nodeDetail(task)
  }

  async resolveFile(id, key) {
    const raw = String(id ?? '').trim()
    if (!UUID_RE.test(raw)) throw notFound('TASK_NOT_FOUND', '任务不存在')
    try {
      const file = this.nodeService.getFile(raw, key)
      const info = await stat(file.path).catch(() => null)
      if (!info?.isFile()) throw notFound('FILE_NOT_FOUND', '任务文件不存在')
      return {
        name: text(file.name || 'file', 250),
        mediaType: text(file.mediaType || 'application/octet-stream', 160),
        size: info.size,
        path: file.path,
      }
    } catch (error) {
      if (error?.status === 404 || error?.code === 'FILE_NOT_FOUND' || error?.code === 'TASK_NOT_FOUND') throw notFound('FILE_NOT_FOUND', '任务文件不存在')
      throw error
    }
  }
}
