import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeConfiguration, scopeCovers } from '../lib/node-configuration.mjs'
import { NodeService } from '../lib/node-service.mjs'
import { composeWorkflowDraft, createDshModelAccess } from '../lib/dsh-models.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}
const catalog = { defaultSelection: { provider: 'default-provider', model: 'default-model' }, models: [{ provider: 'default-provider', id: 'default-model', name: 'Default' }, { provider: 'fixed', id: 'fixed-model', name: 'Fixed' }] }
async function makeConfig(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mesh-node-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const seen = []
  const config = new NodeConfiguration({ rootDir: root, nodeId: 'node-test', secretStore: secrets, modelCatalog: async () => catalog, modelProbe: async model => { seen.push(model.model); return { ok: options.probe ? options.probe(model) : true, message: 'test' } }, ...(options.extra || {}) })
  await config.init()
  return { root, config, secrets, seen }
}
async function readyNode(t, options = {}) {
  const fixture = await makeConfig(t, options)
  const repo = join(fixture.root, 'repo'); await mkdir(repo, { recursive: true })
  const view = await fixture.config.nodeView()
  const saved = await fixture.config.saveDesired({ ...view.desired, resources: [{ id: 'source', name: '源码', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  const check = await fixture.config.checkNode()
  assert.equal(check.canStart, true)
  await fixture.config.apply({ expectedRevision: saved.desired.revision })
  return { ...fixture, repo }
}

test('节点默认端口和访问边界：默认口令不进入配置或读接口，回环直连才免口令', async t => {
  const { config, root, secrets } = await makeConfig(t)
  const view = await config.nodeView()
  assert.equal(view.desired.port, 8657)
  assert.equal(view.desired.host, '127.0.0.1')
  assert.equal(view.remoteAccess, undefined)
  assert.equal(view.tokenConfigured, true)
  const token = await config.getAccessToken()
  assert.ok(token.length >= 40)
  assert.equal(JSON.stringify(view).includes(token), false)
  assert.equal((await readFile(join(root, 'configuration.json'), 'utf8')).includes(token), false)
  assert.equal(await config.isLocalRequestAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8657' } }), true)
  assert.equal(await config.isLocalRequestAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'evil.example:8657' } }), false)
  assert.equal(await config.isLocalRequestAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8657', 'x-forwarded-for': '127.0.0.1' } }), false)
  assert.equal(await config.isLocalRequestAllowed({ socket: { remoteAddress: '192.168.1.20' }, headers: { host: '127.0.0.1:8657' } }), false)
  const web = new WebTaskServer({ nodeService: { config: () => ({ enabled: false, host: '127.0.0.1', port: 8657 }) }, getPassphrase: () => config.getAccessToken(), canBypassAccess: req => config.isLocalRequestAllowed(req), requirePassphrase: true })
  assert.equal(await web.hasHumanAccess({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8657' } }), true)
  assert.equal(await web.hasHumanAccess({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8657', 'x-forwarded-for': '127.0.0.1' } }), false)
  assert.equal(await web.hasHumanAccess({ socket: { remoteAddress: '192.168.1.20' }, headers: { host: 'mesh.example:8657', authorization: 'Bearer ' + token } }), true)
  const rotated = await config.rotateAccessToken()
  assert.equal(rotated.token, await config.getAccessToken())
  assert.notEqual(rotated.token, token)
  await config.checkNode()
  assert.equal((await config.nodeStatus()).state, 'ready')
  assert.ok(secrets.values.has('node-access-token'))
})

test('节点修改先保存再检查再应用，应用失败不覆盖生效配置', async t => {
  const { config, root } = await makeConfig(t)
  const original = config.state.node.applied
  await assert.rejects(() => config.apply(), error => error.code === 'NODE_CHECK_REQUIRED')
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, name: '新名称' }, { expectedRevision: view.desired.revision })
  assert.equal(saved.applied.name, original.name)
  await assert.rejects(() => config.saveDesired({ ...saved.desired, name: '并发覆盖' }, { expectedRevision: view.desired.revision }), error => error.code === 'CONFIG_CONFLICT')
  const check = await config.checkNode(); assert.equal(check.canStart, true)
  config.onApplied = async () => { throw new Error('bind failed') }
  await assert.rejects(() => config.apply({ expectedRevision: saved.desired.revision }), error => error.code === 'NODE_APPLY_FAILED')
  assert.equal(config.state.node.applied.name, original.name)
  config.onApplied = null
  const applied = await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal(applied.applied.name, '新名称')
  assert.equal(root.length > 0, true)
})

test('固定模型失败只做默认模型诊断，不改变绑定；没有可访问模型时不能接收任务', async t => {
  const { config } = await makeConfig(t, { probe: model => model.model !== 'fixed-model' })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, model: { mode: 'fixed', provider: 'fixed', model: 'fixed-model', reasoningEffort: '' } }, { expectedRevision: view.desired.revision })
  const check = await config.checkNode()
  assert.equal(check.canStart, true)
  assert.equal(check.ok, false)
  assert.equal(check.model.bindingUsable, false)
  assert.equal(check.model.fallback.ok, true)
  assert.equal(check.model.configured.model, 'fixed-model')
  assert.equal(saved.desired.model.mode, 'fixed')
  await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal(config.state.node.applied.model.model, 'fixed-model')
  assert.equal((await config.nodeStatus()).state, 'degraded')
  const next = await config.saveDesired({ ...config.state.node.desired, model: { mode: 'inherit', provider: '', model: '', reasoningEffort: '' } }, { expectedRevision: saved.desired.revision })
  assert.equal(next.desired.model.mode, 'inherit')
})

test('没有可访问模型时启动自检阻断应用', async t => {
  const { config } = await makeConfig(t, { probe: () => false })
  const check = await config.checkNode()
  assert.equal(check.canStart, false)
  assert.ok(check.items.some(item => item.code === 'MODEL_UNAVAILABLE' && item.blocking))
  await assert.rejects(() => config.apply(), error => error.code === 'NODE_CHECK_FAILED')
})

test('权限取节点上限与工作流申请的较小值，必需能力缺失阻断而可选能力只收窄', async t => {
  const { config, root } = await readyNode(t)
  const base = { name: '未授权合并', description: '只申请不允许的能力', resources: ['source'], permissions: [{ resourceId: 'source', action: 'edit_workspace', required: true }] }
  const blocked = await config.saveWorkflow(base)
  const checkBlocked = await config.checkWorkflow(blocked.id)
  assert.equal(checkBlocked.ok, false)
  assert.ok(checkBlocked.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE'))
  const optional = await config.saveWorkflow({ ...base, permissions: [{ resourceId: 'source', action: 'edit_workspace', required: false }] })
  const checkOptional = await config.checkWorkflow(optional.id)
  assert.equal(checkOptional.ok, true)
  assert.equal(checkOptional.narrowed.some(item => item.code === 'CAPABILITY_NARROWED'), true)
  const allowed = await config.saveWorkflow({ ...base, permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  const checkAllowed = await config.checkWorkflow(allowed.id)
  assert.equal(checkAllowed.ok, true)
  assert.deepEqual(checkAllowed.effective.map(item => item.action), ['read'])
  assert.equal(scopeCovers({ branches: ['release/*'] }, { branches: ['release/1.0'] }), true)
  assert.equal(scopeCovers({ branches: ['release/*'] }, {}), false)
  assert.equal(root.length > 0, true)
})

test('发布版本不可变；草稿编辑保留已发布版本，节点变化使旧检查失效', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  assert.equal((await config.workflowsView()).workflows[0].availability.available, false)
  const check = await config.checkWorkflow(draft.id); assert.equal(check.ok, true)
  await config.publishWorkflow(draft.id)
  assert.equal(config.workflowAvailability(config.state.workflows.records[draft.id]).available, true)
  const edited = await config.saveWorkflow({ ...draft.draft, name: '改草稿' }, { expectedRevision: draft.draft.revision })
  assert.equal(edited.published.name, '读代码')
  assert.equal(edited.draft.name, '改草稿')
  assert.equal(edited.availability.available, true)
  const allowed = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'read', scope: {} })
  assert.equal(allowed.allowed, true)
  const view = await config.nodeView()
  const changed = await config.saveDesired({ ...view.desired, name: '改变节点' }, { expectedRevision: view.desired.revision })
  await config.checkNode(); await config.apply({ expectedRevision: changed.desired.revision })
  assert.equal(config.workflowAvailability(config.state.workflows.records[draft.id]).available, false)
  assert.equal(config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'read', scope: {} }).allowed, false)
})

test('任务必须通过当前节点和已发布工作流入口，任务记录固定工作流修订和授权', async t => {
  const { config, root } = await readyNode(t)
  const notReady = await makeConfig(t)
  const blockedNode = new NodeService({ rootDir: join(root, 'blocked-node') }); await blockedNode.init(); blockedNode.workflowGate = input => notReady.config.admit(input)
  await assert.rejects(() => blockedNode.createTask({ title: '探针', description: '运行', workflow: 'probe' }), error => error.code === 'NODE_NOT_READY')
  const nodeRoot = join(root, 'tasks-node')
  const node = new NodeService({ rootDir: nodeRoot })
  await node.init(); node.workflowGate = input => config.admit(input); node.workRunner = async () => ({ summary: '内部探针完成', artifacts: [] })
  const task = await node.createTask({ title: '探针', description: '运行', workflow: 'probe' })
  const done = await node.waitForTask(task.taskId); assert.equal(done.status, 'succeeded')
  const draft = await config.saveWorkflow({ name: '读代码', description: '读取', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  await assert.rejects(() => config.admit({ workflowId: draft.id, mode: 'local' }), error => error.code === 'WORKFLOW_NOT_AVAILABLE')
  await config.checkWorkflow(draft.id); await config.publishWorkflow(draft.id)
  const configured = await node.createTask({ title: '执行工作流', description: '运行', workflowId: draft.id, mode: 'local' })
  assert.equal(configured.workflow, 'work')
  assert.equal(configured.workflowId, draft.id)
  assert.equal(configured.workflowRevision, 1)
  assert.deepEqual(configured.admittedPermissions.map(item => item.action), ['read'])
  const finished = await node.waitForTask(configured.taskId)
  assert.equal(finished.status, 'succeeded')
})

test('AI 只能从节点现有资源和动作中组合草稿，未知引用不会变成授权', async () => {
  const llm = { async *stream() { yield { type: 'text-delta', text: JSON.stringify({ name: '草稿', description: '读源码', templateId: 'probe', resources: ['source', 'unknown'], permissions: [{ resourceId: 'source', action: 'read', required: true }, { resourceId: 'unknown', action: 'deploy', required: true }, { resourceId: 'source', action: 'invented' }] }) }; yield { type: 'finish', reason: 'stop' } } }
  const ctx = { get: name => name === 'llm' ? llm : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: '读源码', resources: [{ id: 'source', name: '源码', kind: 'local', ceiling: [{ action: 'read' }], actions: ['read', 'edit_workspace'] }], actions: { read: { label: '读取' } } })
  assert.equal(draft.templateId, undefined, '草稿生成器不再返回执行模板')
  assert.deepEqual(draft.resources, ['source'])
  assert.deepEqual(draft.permissions, [{ resourceId: 'source', action: 'read', scope: {}, required: true }])
})

test('模型目录来自 DSH 服务，真实探测直接调用无工具的小请求', async () => {
  const calls = []
  const llm = {
    listProviders: () => [{ id: 'p1', name: 'Provider 1' }],
    listModels: async () => [{ id: 'm1', name: 'Model 1' }],
    async *stream(options) { calls.push(options); yield { type: 'text-delta', text: 'OK' }; yield { type: 'finish', reason: 'stop' } },
  }
  const ctx = { get: name => name === 'llm' ? llm : name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p1', model: 'm1' }) } : undefined }
  const access = createDshModelAccess(ctx)
  const models = await access.catalog()
  assert.deepEqual(models.models.map(model => model.id), ['m1'])
  assert.deepEqual(models.defaultSelection, { provider: 'p1', model: 'm1' })
  const result = await access.probe(models.defaultSelection)
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tools, undefined)
  assert.equal(calls[0].messages[0].role, 'user')
})

test('工作流定义不再携带执行模板：视图无 templates，输入残留 templateId 被忽略', async t => {
  const { config } = await readyNode(t)
  const view = await config.workflowsView()
  assert.equal(view.templates, undefined, 'workflowsView 不再返回执行模板目录')
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', templateId: 'resource-summary', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  assert.equal(draft.draft.templateId, undefined, '草稿忽略并丢弃 templateId')
  const check = await config.checkWorkflow(draft.id); assert.equal(check.ok, true)
  await config.publishWorkflow(draft.id)
  const published = config.state.workflows.records[draft.id].published
  assert.equal(published.templateId, undefined, '已发布版本不含 templateId')
  const resaved = await config.saveWorkflow({ ...draft.draft }, { expectedRevision: draft.draft.revision })
  assert.equal(resaved.draft.templateId, undefined)
  assert.equal((await config.workflowsView()).workflows.length, 1)
})

test('旧持久化记录残留的 templateId 不在工作流视图中回显，保存后运行时记录也不再含', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  await config.checkWorkflow(draft.id); await config.publishWorkflow(draft.id)
  const record = config.state.workflows.records[draft.id]
  record.draft.templateId = 'probe'
  record.published.templateId = 'resource-summary'
  const shown = (await config.workflowsView()).workflows.find(item => item.id === draft.id)
  assert.equal(shown.draft.templateId, undefined, '视图草稿不回显旧 templateId')
  assert.equal(shown.published.templateId, undefined, '视图已发布版本不回显旧 templateId')
  const resaved = await config.saveWorkflow({ ...record.draft }, { expectedRevision: record.draft.revision })
  assert.equal(resaved.draft.templateId, undefined)
  assert.equal(config.state.workflows.records[draft.id].draft.templateId, undefined, '保存后运行时草稿不再含 templateId')
  assert.equal(config.state.workflows.records[draft.id].published.templateId, undefined, '已发布版本保持清理前发布时的形态')
})

test('已发布工作流统一走通用 DSH Agent：固定修订、只带选中资源、不自动转发', async t => {
  const { config, root, repo } = await readyNode(t)
  const other = join(root, 'other-dir'); await mkdir(other, { recursive: true })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, resources: [...view.desired.resources, { id: 'extra', name: '未选中目录', kind: 'local', locator: other, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  await config.checkNode(); await config.apply({ expectedRevision: saved.desired.revision })
  const draft = await config.saveWorkflow({ name: '读取源码', description: '列出目录', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  const check = await config.checkWorkflow(draft.id); assert.equal(check.ok, true)
  await config.publishWorkflow(draft.id)
  const node = new NodeService({ rootDir: join(root, 'work-node') }); await node.init()
  node.workflowGate = input => config.admit(input)
  const received = []
  node.workRunner = async work => { received.push(work); return { summary: '工作流执行完成', artifacts: [] } }
  const task = await node.createTask({ title: '执行工作流', description: '读取源码并总结', workflowId: draft.id, mode: 'local' })
  const done = await node.waitForTask(task.taskId)
  assert.equal(done.status, 'succeeded')
  assert.equal(done.workflow, 'work')
  assert.equal(done.workflowId, draft.id)
  assert.equal(done.workflowRevision, 1)
  assert.equal(done.workflowName, '读取源码')
  assert.deepEqual(done.admittedPermissions.map(item => item.action), ['read'])
  assert.equal(done.mode, 'local')
  assert.equal(done.autoRoute, undefined, '工作流任务不自动转发')
  assert.equal(received.length, 1)
  assert.equal(received[0].title, '执行工作流')
  assert.equal(received[0].description, '读取源码并总结')
  assert.deepEqual(received[0].resources, [{ id: 'source', name: '源码', kind: 'local', locator: repo }], 'worker 只收到工作流选中的资源')
  assert.equal(received[0].resources.some(item => item.id === 'extra'), false)
  await assert.rejects(() => config.admit({ workflowId: draft.id, mode: 'network' }), error => error.code === 'WORKFLOW_REMOTE_UNSUPPORTED')
})

test('模型绑定不可用时工作流自检以 MODEL_BINDING_UNAVAILABLE 阻断', async t => {
  const { config } = await makeConfig(t, { probe: model => model.model !== 'fixed-model' })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, model: { mode: 'fixed', provider: 'fixed', model: 'fixed-model', reasoningEffort: '' } }, { expectedRevision: view.desired.revision })
  await config.checkNode()
  await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal((await config.nodeStatus()).state, 'degraded')
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: [], permissions: [] })
  const check = await config.checkWorkflow(draft.id)
  assert.equal(check.ok, false)
  assert.ok(check.blockers.some(item => item.code === 'MODEL_BINDING_UNAVAILABLE'))
  assert.equal(check.blockers.some(item => /模板/.test(item.message || '')), false, '阻断文案不再提执行模板')
})

test('工作流选中的资源不在生效配置时自检阻断', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '丢失资源', description: '引用不存在的资源', resources: ['ghost'], permissions: [] })
  const check = await config.checkWorkflow(draft.id)
  assert.equal(check.ok, false)
  assert.ok(check.blockers.some(item => item.code === 'RESOURCE_NOT_FOUND' && item.resourceId === 'ghost'))
})
