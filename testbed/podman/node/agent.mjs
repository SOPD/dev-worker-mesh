import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeService } from '../lib/node-service.mjs'
import { NodeRequestRouter, nodeRequestErrorResponse } from '../lib/node-http.mjs'
import { LINK_TOKEN_REF } from '../lib/node-configuration.mjs'
import { normalizeSeenNodes } from '../lib/propagation-filter.mjs'

const ALIAS = process.env.LAB_ALIAS || 'node'
const DATA_DIR = process.env.LAB_DATA_DIR || '/data'
const NODE_PORT = Number(process.env.LAB_NODE_PORT || 8657)
const CONTROL_PORT = Number(process.env.LAB_CONTROL_PORT || 8658)
const NODE_ROOT = join(DATA_DIR, 'node')
const SECRETS_FILE = join(DATA_DIR, 'secrets.json')
const BOOT_TIME = new Date().toISOString()

function log(level, message, extra = {}) {
  const entry = { ts: new Date().toISOString(), level, alias: ALIAS, message, ...extra }
  process.stdout.write(JSON.stringify(entry) + '\n')
}

function intEnv(name, fallback) {
  const value = Number(process.env[name])
  return Number.isFinite(value) ? value : fallback
}

async function readSecrets() {
  try { return JSON.parse(await readFile(SECRETS_FILE, 'utf8')) } catch (error) { if (error?.code === 'ENOENT') return {}; throw error }
}

let writeChain = Promise.resolve()
function serialize(task) {
  const result = writeChain.then(task, task)
  writeChain = result.catch(() => {})
  return result
}

async function writeSecrets(data) {
  const tmp = `${SECRETS_FILE}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await rename(tmp, SECRETS_FILE)
}

const secretStore = {
  async get(ref) { const data = await readSecrets(); return data[ref] },
  async set(ref, value) { return serialize(async () => { const data = await readSecrets(); data[ref] = value; await writeSecrets(data) }) },
  async remove(ref) { return serialize(async () => { const data = await readSecrets(); delete data[ref]; await writeSecrets(data) }) },
}

async function readControlBody(req, limit = 8 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw Object.assign(new Error('控制面请求体过大'), { code: 'BODY_TOO_LARGE', status: 413 })
    chunks.push(chunk)
  }
  if (!total) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('控制面请求体不是有效 JSON'), { code: 'BAD_JSON', status: 400 }) }
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
  res.end(body)
}

function configView() {
  const config = node.config()
  return {
    enabled: config.enabled, host: config.host, port: config.port, publicBaseUrl: config.publicBaseUrl,
    selectionMs: config.selectionMs, taskDeadlineMs: config.taskDeadlineMs,
    acceptWorkflows: config.acceptWorkflows, nodeId: node.nodeId,
  }
}

await mkdir(NODE_ROOT, { recursive: true })
const initialSecrets = await readSecrets()
if (!initialSecrets[LINK_TOKEN_REF]) await secretStore.set(LINK_TOKEN_REF, randomBytes(32).toString('base64url'))

const acceptWorkflowsRaw = process.env.LAB_ACCEPT_WORKFLOWS
const acceptWorkflows = acceptWorkflowsRaw === undefined ? ['probe', 'file-echo'] : acceptWorkflowsRaw.split(',').map(item => item.trim()).filter(Boolean)
const selectionRaw = Number(process.env.LAB_SELECTION_MS)
const selectionMs = Number.isFinite(selectionRaw) ? Math.max(0, Math.floor(selectionRaw)) : 30000

const node = new NodeService({
  rootDir: NODE_ROOT,
  defaultConfig: {
    enabled: true, host: '0.0.0.0', port: NODE_PORT,
    publicBaseUrl: process.env.LAB_PUBLIC_BASE_URL || `http://node-${ALIAS}:${NODE_PORT}`,
    taskDeadlineMs: intEnv('LAB_TASK_DEADLINE_MS', 120000),
    selectionMs,
    acceptWorkflows,
  },
  logger: { info: message => log('info', message), warn: message => log('warn', message) },
  secretStore,
})
await node.init()
await node.setPublicBaseUrl(process.env.LAB_PUBLIC_BASE_URL || `http://node-${ALIAS}:${NODE_PORT}`)

if (process.env.LAB_STUB_WORK_RUNNER === '1') {
  node.workRunner = async work => {
    await mkdir(work.deliverablesDir, { recursive: true })
    const content = `stub-work-runner:${work.taskId}`
    const file = join(work.deliverablesDir, 'stub-artifact.txt')
    await writeFile(file, content, 'utf8')
    return { summary: `stub-work-runner 完成 ${work.taskId}`, artifacts: [{ path: file, name: 'stub-artifact.txt', mediaType: 'text/plain; charset=utf-8' }] }
  }
  log('info', 'stub work runner enabled (LAB_STUB_WORK_RUNNER=1)')
}

node.on('change', task => {
  if (task?.taskId) log('info', 'task changed', { taskId: task.taskId, status: task.status, mode: task.mode })
})

const offerEvents = []
const productHandleOffer = node.handleOffer.bind(node)
node.handleOffer = async (wrapper, options = {}) => {
  const seenNodes = normalizeSeenNodes(wrapper?.seenNodes)
  const event = {
    ts: new Date().toISOString(),
    fromNodeId: String(options.fromNodeId ?? ''),
    offerId: String(wrapper?.offer?.offerId ?? ''),
    seenKind: seenNodes?.kind ?? '',
    seenNodeIds: seenNodes?.kind === 'ids' ? seenNodes.nodeIds : [],
    accepted: false,
    forwarded: false,
    forwardedCount: null,
    reason: '',
  }
  try {
    const result = await productHandleOffer(wrapper, options)
    event.accepted = result?.accepted === true
    event.forwarded = result?.forwarded === true
    event.forwardedCount = result?.forwardedCount ?? null
    event.reason = String(result?.reason || (event.accepted ? 'ACCEPTED' : event.forwarded ? 'FORWARDED' : 'NO_TARGET'))
    return result
  } catch (error) {
    event.reason = 'ERROR:' + String(error?.code || 'NODE_ERROR')
    throw error
  } finally {
    offerEvents.push(event)
    if (offerEvents.length > 200) offerEvents.splice(0, offerEvents.length - 200)
  }
}

const router = new NodeRequestRouter({ nodeService: node, canAccessHuman: async () => true })
const productServer = createServer((req, res) => {
  router.handle(req, res).then(handled => {
    if (!handled && !res.headersSent) { res.statusCode = 404; res.end('not found') }
  }).catch(error => {
    if (!res.headersSent) {
      const mapped = nodeRequestErrorResponse(error)
      res.statusCode = mapped.status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: { code: mapped.code, message: mapped.message } }))
    } else res.end()
  })
})
await new Promise(resolve => productServer.listen(NODE_PORT, '0.0.0.0', resolve))

const controlServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://lab')
    const path = url.pathname
    const method = req.method || 'GET'
    if (method === 'GET' && path === '/lab/health') return sendJson(res, 200, { ok: true, alias: ALIAS })
    if (method === 'GET' && path === '/lab/identity') return sendJson(res, 200, { ok: true, alias: ALIAS, nodeId: node.nodeId, linkToken: await node.getLinkToken() })
    if (method === 'GET' && path === '/lab/snapshot') {
      return sendJson(res, 200, { ok: true, alias: ALIAS, nodeId: node.nodeId, config: configView(), peers: await node.peersView(), tasks: await node.listTasks() })
    }
    if (method === 'GET' && path === '/lab/events') return sendJson(res, 200, { ok: true, alias: ALIAS, events: offerEvents })
    if (method === 'POST' && path === '/lab/tasks') {
      const body = await readControlBody(req)
      const input = {
        title: body.title, description: body.description, workflow: body.workflow, mode: body.mode,
        probeReply: body.probeReply, selectionMs: body.selectionMs, taskDeadlineMs: body.taskDeadlineMs,
      }
      if (Array.isArray(body.attachments)) {
        input.attachments = body.attachments.map(item => ({
          name: item?.name, mimeType: item?.mimeType || item?.mediaType || 'application/octet-stream',
          data: Buffer.from(String(item?.dataBase64 ?? ''), 'base64'),
        }))
      }
      const task = await node.createTask(input, { trigger: { kind: 'lab' } })
      return sendJson(res, 201, { ok: true, task })
    }
    let match = path.match(/^\/lab\/tasks\/([0-9a-f-]{36})$/)
    if (match && method === 'GET') {
      const task = node.getTask(match[1])
      if (!task) return sendJson(res, 404, { ok: false, error: { status: 404, code: 'TASK_NOT_FOUND', message: '任务不存在' } })
      return sendJson(res, 200, { ok: true, task })
    }
    if (method === 'POST' && path === '/lab/peers') {
      const body = await readControlBody(req)
      const peer = await node.addPeer(String(body.baseUrl ?? ''), String(body.linkToken ?? ''))
      return sendJson(res, 200, { ok: true, peer })
    }
    if (method === 'POST' && path === '/lab/peers/reconnect') {
      const results = await node.reconnectPeers()
      return sendJson(res, 200, { ok: true, results })
    }
    match = path.match(/^\/lab\/peers\/([0-9a-f-]{36})$/)
    if (match && method === 'DELETE') {
      const result = await node.removePeer(match[1])
      return sendJson(res, 200, { ok: true, result })
    }
    return sendJson(res, 404, { ok: false, error: { status: 404, code: 'NOT_FOUND', message: '控制面路由不存在' } })
  } catch (error) {
    const mapped = nodeRequestErrorResponse(error)
    if (!res.headersSent) sendJson(res, mapped.status, { ok: false, error: { status: mapped.status, code: mapped.code, message: mapped.message } })
    else res.end()
  }
})
await new Promise(resolve => controlServer.listen(CONTROL_PORT, '0.0.0.0', resolve))

log('info', 'agent started', { nodeId: node.nodeId, nodePort: NODE_PORT, controlPort: CONTROL_PORT, publicBaseUrl: node.config().publicBaseUrl, acceptWorkflows, selectionMs: node.config().selectionMs, taskDeadlineMs: node.config().taskDeadlineMs, workRunner: Boolean(node.workRunner) })

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  log('info', 'shutting down', { signal })
  await new Promise(resolve => { productServer.close(() => resolve()); controlServer.close(() => resolve()) })
  await node.dispose().catch(() => {})
  process.exit(0)
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { void shutdown(signal) })
