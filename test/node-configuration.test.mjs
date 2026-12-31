import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeConfiguration, scopeCovers } from '../lib/node-configuration.mjs'
import { NodeService } from '../lib/node-service.mjs'
import { composeWorkflowDraft, createDshModelAccess } from '../lib/dsh-models.mjs'
import { extractJsonObjects, parseJsonLenient, pickWorkflowDraftCandidate, stripTrailingCommas } from '../lib/workflow-draft-json.mjs'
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
test('节点修改先保存再应用，未自检也能应用；应用失败不覆盖生效配置', async t => {
  const { config, root } = await makeConfig(t)
  const original = config.state.node.applied
  const view = await config.nodeView()
  assert.equal(config.selfCheckCompleted(), false)
  assert.equal(view.status.state, 'unchecked')
  assert.equal(view.status.canStart, true)
  assert.match(view.status.message, /自检/)
  const saved = await config.saveDesired({ ...view.desired, name: '新名称' }, { expectedRevision: view.desired.revision })
  assert.equal(saved.applied.name, original.name)
  await assert.rejects(() => config.saveDesired({ ...saved.desired, name: '并发覆盖' }, { expectedRevision: view.desired.revision }), error => error.code === 'CONFIG_CONFLICT')
  await assert.rejects(() => config.apply({ expectedRevision: view.desired.revision }), error => {
    assert.equal(error.code, 'CONFIG_CONFLICT')
    assert.equal(/自检|检查/.test(error.message), false, '冲突文案不再要求重新自检')
    return true
  })
  assert.equal(config.state.node.applied.name, original.name)
  config.onApplied = async () => { throw new Error('bind failed') }
  await assert.rejects(() => config.apply({ expectedRevision: saved.desired.revision }), error => error.code === 'NODE_APPLY_FAILED')
  assert.equal(config.state.node.applied.name, original.name)
  config.onApplied = null
  const applied = await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal(applied.applied.name, '新名称')
  assert.equal(applied.status.state, 'unchecked')
  assert.equal(applied.status.ready, true)
  assert.equal(applied.status.canStart, true)
  assert.equal(config.selfCheckCompleted(), false)
  assert.equal(root.length > 0, true)
})

test('监听未启动才是阻塞状态，未自检与自检未通过都只是提示', async t => {
  const { config } = await makeConfig(t)
  assert.equal(config.nodeStatus().canStart, true)
  config.setListenerStatus({ running: false, error: 'EADDRINUSE' })
  const blocked = config.nodeStatus()
  assert.equal(blocked.state, 'blocked')
  assert.equal(blocked.ready, false)
  assert.equal(blocked.canStart, false)
  assert.match(blocked.message, /监听未启动/)
  config.setListenerStatus({ running: true, urls: ['http://127.0.0.1:8657'] })
  assert.equal(config.nodeStatus().canStart, true)
  await config.checkNode()
  const checked = config.nodeStatus()
  assert.equal(checked.state, 'ready')
  assert.equal(checked.canStart, true)
})

test('固定模型失败只做默认模型诊断，不改变绑定，应用后仅为提示状态', async t => {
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

test('没有可访问模型时自检仍给出阻断项，但不阻止应用，状态只是降级提示', async t => {
  const { config } = await makeConfig(t, { probe: () => false })
  const check = await config.checkNode()
  assert.equal(check.canStart, false)
  assert.ok(check.items.some(item => item.code === 'MODEL_UNAVAILABLE' && item.blocking))
  const view = await config.nodeView()
  const applied = await config.apply({ expectedRevision: view.desired.revision })
  assert.equal(applied.applied.revision, view.desired.revision)
  const status = config.nodeStatus()
  assert.equal(status.state, 'degraded')
  assert.equal(status.ready, true)
  assert.equal(status.canStart, true)
  assert.match(status.message, /自检只是提示/)
  assert.equal(config.selfCheckCompleted(), false)
})

test('未自检的节点也能提交并执行任务，自检只上报状态', async t => {
  const { config, root } = await makeConfig(t)
  const draft = await config.saveWorkflow({ name: '未自检发布', description: '无资源工作流', resources: [], permissions: [] })
  await config.publishWorkflow(draft.id)
  const node = new NodeService({ rootDir: join(root, 'unchecked-node') })
  await node.init(); t.after(() => node.dispose())
  node.workflowGate = input => config.admit(input)
  node.selfCheckProvider = () => config.selfCheckCompleted()
  node.workRunner = async () => ({ summary: '未自检节点完成', artifacts: [] })
  const probe = await node.createTask({ title: '探针', description: '运行', workflow: 'probe' })
  assert.equal((await node.waitForTask(probe.taskId)).status, 'succeeded')
  const work = await node.createTask({ title: '工作流任务', description: '运行', workflowId: draft.id, mode: 'local' })
  assert.equal(work.selfChecked, false)
  assert.deepEqual(work.admittedPermissions, [])
  assert.equal((await node.waitForTask(work.taskId)).status, 'succeeded')
  assert.equal(config.selfCheckCompleted(), false)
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
  const declared = await config.saveWorkflow({ name: '声明未验证动作', description: '声明本地提交', resources: ['source'], permissions: [{ resourceId: 'source', action: 'commit_local', required: true }] })
  await config.publishWorkflow(declared.id)
  const unsupported = config.authorizeAction({ workflowId: declared.id, workflowRevision: 1, resourceId: 'source', action: 'commit_local', scope: {} })
  assert.equal(unsupported.allowed, false)
  assert.equal(unsupported.code, 'RESOURCE_ACTION_UNSUPPORTED')
  const undeclared = config.authorizeAction({ workflowId: declared.id, workflowRevision: 1, resourceId: 'source', action: 'deploy', scope: {} })
  assert.equal(undeclared.allowed, false)
  assert.equal(undeclared.code, 'ACTION_NOT_GRANTED')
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
  assert.equal(config.workflowAvailability(config.state.workflows.records[draft.id]).selfChecked, true)
  const edited = await config.saveWorkflow({ ...draft.draft, name: '改草稿' }, { expectedRevision: draft.draft.revision })
  assert.equal(edited.published.name, '读代码')
  assert.equal(edited.draft.name, '改草稿')
  assert.equal(edited.availability.available, true)
  assert.equal(edited.availability.selfChecked, true)
  const allowed = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'read', scope: {} })
  assert.equal(allowed.allowed, true)
  const view = await config.nodeView()
  const changed = await config.saveDesired({ ...view.desired, name: '改变节点' }, { expectedRevision: view.desired.revision })
  await config.checkNode(); await config.apply({ expectedRevision: changed.desired.revision })
  const stale = config.workflowAvailability(config.state.workflows.records[draft.id])
  assert.equal(stale.available, true)
  assert.equal(stale.selfChecked, false)
  assert.ok(stale.blockers.some(item => item.code === 'CHECK_STALE'))
  assert.deepEqual(stale.narrowed, [])
  assert.deepEqual(stale.effective, [])
  const stillAllowed = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'read', scope: {} })
  assert.equal(stillAllowed.allowed, true, '自检失效不再作为授权前置')
  assert.equal(stillAllowed.code, 'ALLOWED')
  const notGranted = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'edit_workspace', scope: {} })
  assert.equal(notGranted.allowed, false)
  assert.equal(notGranted.code, 'ACTION_NOT_GRANTED')
  const wrongRevision = config.authorizeAction({ workflowId: draft.id, workflowRevision: 99, resourceId: 'source', action: 'read', scope: {} })
  assert.equal(wrongRevision.allowed, false)
  assert.equal(wrongRevision.code, 'WORKFLOW_REVISION_MISMATCH')
  const unknownResource = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'ghost', action: 'read', scope: {} })
  assert.equal(unknownResource.allowed, false)
  assert.equal(unknownResource.code, 'ACTION_NOT_GRANTED')
})

test('任务必须通过当前节点和已发布工作流入口，任务记录固定工作流修订和授权', async t => {
  const { config, root } = await readyNode(t)
  const notReady = await makeConfig(t)
  const uncheckedNode = new NodeService({ rootDir: join(root, 'unchecked-entry-node') }); await uncheckedNode.init(); t.after(() => uncheckedNode.dispose())
  uncheckedNode.workflowGate = input => notReady.config.admit(input)
  uncheckedNode.workRunner = async () => ({ summary: '未自检入口完成', artifacts: [] })
  const uncheckedTask = await uncheckedNode.createTask({ title: '探针', description: '运行', workflow: 'probe' })
  assert.equal((await uncheckedNode.waitForTask(uncheckedTask.taskId)).status, 'succeeded', '未自检节点仍是有效任务入口')
  await assert.rejects(() => notReady.config.admit({ workflowId: 'workflow-missing', mode: 'local' }), error => error.code === 'WORKFLOW_NOT_AVAILABLE')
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
  assert.equal(configured.selfChecked, true)
  const finished = await node.waitForTask(configured.taskId)
  assert.equal(finished.status, 'succeeded')
})

test('未自检的已发布工作流仍可执行任务并标记 selfChecked，发布后补自检会反映到后续任务', async t => {
  const { config, root } = await readyNode(t)
  const node = new NodeService({ rootDir: join(root, 'unchecked-workflow-node') })
  await node.init(); t.after(() => node.dispose())
  node.workflowGate = input => config.admit(input)
  node.workRunner = async () => ({ summary: '工作流任务完成', artifacts: [] })
  const draft = await config.saveWorkflow({
    name: '未自检发布', description: '读取源码',
    resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }],
  })
  const published = await config.publishWorkflow(draft.id)
  assert.equal(published.selfChecked, false)
  const unchecked = await node.createTask({ title: '未自检任务', description: '直接运行', workflowId: draft.id, mode: 'local' })
  assert.equal(unchecked.selfChecked, false)
  assert.deepEqual(unchecked.admittedPermissions, [])
  assert.equal(unchecked.workflowRevision, 1)
  const stored = JSON.parse(await readFile(join(node.tasksDir, unchecked.taskId, 'task.json'), 'utf8'))
  assert.equal(stored.selfChecked, false)
  assert.deepEqual(stored.admittedPermissions, [])
  const finished = await node.waitForTask(unchecked.taskId)
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.selfChecked, false)
  await config.checkWorkflow(draft.id)
  const checked = await node.createTask({ title: '已自检任务', description: '补自检后运行', workflowId: draft.id, mode: 'local' })
  assert.equal(checked.selfChecked, true)
  assert.deepEqual(checked.admittedPermissions.map(item => item.action), ['read'])
  const checkedFinished = await node.waitForTask(checked.taskId)
  assert.equal(checkedFinished.status, 'succeeded')
  assert.equal(checkedFinished.selfChecked, true)
})

test('AI 只能从节点现有资源和动作中组合草稿，未知引用不会变成授权', async () => {
  const llm = { async *stream() { yield { type: 'text-delta', text: JSON.stringify({ name: '草稿', description: '读源码', templateId: 'probe', resources: ['source', 'unknown'], permissions: [{ resourceId: 'source', action: 'read', required: true }, { resourceId: 'unknown', action: 'deploy', required: true }, { resourceId: 'source', action: 'invented' }] }) }; yield { type: 'finish', reason: { kind: 'stop' } } } }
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
    async *stream(options) { calls.push(options); yield { type: 'text-delta', text: 'OK' }; yield { type: 'finish', reason: { kind: 'stop' } } },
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

test('工作流草稿：error 与 aborted finish 透出真实失败，不支持的推理强度给出可操作提示', async () => {
  const ctxFor = chunks => ({ get: name => name === 'llm' ? { async *stream() { for (const chunk of chunks) yield chunk } } : undefined })
  const unsupported = { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'provider "lingbao" model "Qwen4-35B-A3B" does not support reasoning effort "high"' } } }
  await assert.rejects(() => composeWorkflowDraft(ctxFor([unsupported]), { provider: 'lingbao', model: 'Qwen4-35B-A3B', reasoningEffort: 'high' }, { description: '读取源码', resources: [] }), error => {
    assert.match(error.message, /模型调用失败：provider "lingbao" model "Qwen4-35B-A3B" does not support reasoning effort "high"（UNSUPPORTED_REASONING_EFFORT）/)
    assert.match(error.message, /在节点配置中把推理强度留空或改为模型支持的值/)
    assert.equal(error.message.includes('没有返回可识别的工作流 JSON'), false)
    return true
  })
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'rate limited' } } }]), { provider: 'p', model: 'm' }, { description: 'x', resources: [] }), error => /模型调用失败：rate limited（RATE_LIMIT）/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":"partial' }, { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'request aborted' } } }]), { provider: 'p', model: 'm' }, { description: 'x', resources: [] }), error => /模型调用已中止：request aborted（ABORTED）/.test(error.message))
})

test('工作流草稿：max-tokens 截断、无 finish、空响应和纯散文可区分，完整 JSON 仍成功', async () => {
  const ctxFor = chunks => ({ get: name => name === 'llm' ? { async *stream() { for (const chunk of chunks) yield chunk } } : undefined })
  const selection = { provider: 'p', model: 'm' }; const input = { description: 'x', resources: [] }
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":"partial' }, { type: 'finish', reason: { kind: 'max-tokens', maxTokens: 512 } }]), selection, input), error => /模型输出达到 token 上限（512），工作流 JSON 被截断/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":"partial' }, { type: 'finish', reason: { kind: 'max-tokens' } }]), selection, input), error => /模型输出达到 token 上限（4000），工作流 JSON 被截断/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":"n","description":"d","resources":[],"permissions":[]}' }]), selection, input), error => /模型流没有正常结束。/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'finish', reason: { kind: 'stop' } }]), selection, input), error => /模型返回了空响应。/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '这段回复不是 JSON' }, { type: 'finish', reason: { kind: 'stop' } }]), selection, input), error => /模型没有返回可识别的工作流 JSON。/.test(error.message))
  await assert.rejects(() => composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":}' }, { type: 'finish', reason: { kind: 'stop' } }]), selection, input), error => /模型返回的 JSON 无法解析。/.test(error.message))
  const complete = await composeWorkflowDraft(ctxFor([{ type: 'text-delta', text: '{"name":"n","description":"d","resources":[],"permissions":[]}' }, { type: 'finish', reason: { kind: 'max-tokens' } }]), selection, input)
  assert.equal(complete.name, 'n')
})

test('工作流草稿：说明文字、代码围栏与干扰花括号下仍能提取合法 JSON', async () => {
  const draftJson = JSON.stringify({ name: '草稿', description: 'd', flow: { name: '读取', task: 't', outcomes: [{ label: '完成', next: null, newSession: false }] }, resources: [], permissions: [] })
  const text = '好的。注意 {示例} 占位符：\n```json\n' + draftJson + '\n```\n这样满足 {要求} 吗？'
  const ctx = { get: name => name === 'llm' ? { async *stream() { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } } } } : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'x', resources: [] })
  assert.equal(draft.name, '草稿')
  assert.equal(draft.flow.name, '读取')
  assert.deepEqual(draft.flow.outcomes, [{ label: '完成', next: null, newSession: false }])
})

test('工作流草稿：多个合法 JSON 时优先选中草稿字段最齐的对象', async () => {
  const example = JSON.stringify({ name: '示例节点', task: '示例任务，不是草稿' })
  const draftJson = JSON.stringify({ name: '草稿', description: 'd', flow: { name: '读取', task: 't', outcomes: [{ label: '完成', next: null, newSession: false }] }, resources: [], permissions: [] })
  const text = '先看示例：' + example + '\n最终草稿：\n' + draftJson
  const ctx = { get: name => name === 'llm' ? { async *stream() { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } } } } : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'x', resources: [] })
  assert.equal(draft.name, '草稿')
  assert.equal(draft.description, 'd')
  assert.ok(draft.flow)
  assert.equal(draft.flow.name, '读取')
})

test('工作流草稿：对象与数组尾逗号最小容错', async () => {
  const text = '{"name":"n","description":"d","resources":[], "permissions":[],"flow":{"name":"a","task":"t","outcomes":[{"label":"完成","next":null,"newSession":false},]},}'
  const ctx = { get: name => name === 'llm' ? { async *stream() { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } } } } : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'x', resources: [] })
  assert.equal(draft.name, 'n')
  assert.equal(draft.description, 'd')
  assert.equal(draft.flow.name, 'a')
  assert.deepEqual(draft.flow.outcomes, [{ label: '完成', next: null, newSession: false }])
})

test('工作流草稿：首次语法坏时进行一次修复重试并采用重试结果', async () => {
  const broken = '{"name":"草稿","description":,"flow":{"name":"读取","task":"t","outcomes":[{"label":"完成","next":null,"newSession":false}]}}'
  const fixed = JSON.stringify({ name: '草稿', description: '修复后', flow: { name: '读取', task: 't', outcomes: [{ label: '完成', next: null, newSession: false }] }, resources: [], permissions: [] })
  const calls = []
  const llm = { async *stream(options) { calls.push(options); yield { type: 'text-delta', text: calls.length === 1 ? broken : fixed }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const ctx = { get: name => name === 'llm' ? llm : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'x', resources: [] })
  assert.equal(calls.length, 2)
  assert.equal(draft.name, '草稿')
  assert.equal(draft.description, '修复后')
  assert.equal(draft.flow.name, '读取')
  assert.equal(calls[1].purpose, 'dev-worker-workflow-draft-repair')
  assert.equal(calls[1].provider, 'p')
  assert.equal(calls[1].model, 'm')
  assert.match(calls[1].system, /修正为一个合法 JSON 对象/)
  const focus = calls[1].messages[0].content[0].text
  assert.ok(focus.includes('修正为合法 JSON 对象'))
  assert.ok(focus.includes('"name":"草稿"'))
  assert.ok(focus.length < 7000)
})

test('工作流草稿：修复重试仍失败时明确拒绝且只重试一次', async () => {
  const calls = []
  const llm = { async *stream(options) { calls.push(options); yield { type: 'text-delta', text: '{"name":}' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const ctx = { get: name => name === 'llm' ? llm : undefined }
  await assert.rejects(() => composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'x', resources: [] }), error => /模型返回的 JSON 无法解析。/.test(error.message))
  assert.equal(calls.length, 2)
})

test('工作流草稿：修复重试输入长度受限', async () => {
  const broken = '{"name":"' + 'x'.repeat(9000) + '",,}'
  const fixed = JSON.stringify({ name: 'n', description: 'd', resources: [], permissions: [] })
  const calls = []
  const llm = { async *stream(options) { calls.push(options); yield { type: 'text-delta', text: calls.length === 1 ? broken : fixed }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const draft = await composeWorkflowDraft({ get: name => name === 'llm' ? llm : undefined }, { provider: 'p', model: 'm' }, { description: 'x', resources: [] })
  assert.equal(draft.name, 'n')
  assert.equal(calls.length, 2)
  const focus = calls[1].messages[0].content[0].text
  assert.ok(focus.length <= '把下面的内容修正为合法 JSON 对象：\n'.length + 6000)
})

test('workflow-draft-json：花括号配对感知字符串与转义，尾逗号修复与候选选择', () => {
  const tricky = 'pre {"a":"has { } and \\" inside"} post'
  const spans = extractJsonObjects(tricky)
  assert.ok(spans.length >= 1)
  assert.equal(parseJsonLenient(spans[0].text).a, 'has { } and " inside')
  assert.equal(stripTrailingCommas('[1, 2, ]'), '[1, 2 ]')
  assert.equal(stripTrailingCommas('{"k":"a,b","n":[1,2,]}'), '{"k":"a,b","n":[1,2]}')
  assert.equal(parseJsonLenient('{"bad":,}'), null)
  assert.equal(pickWorkflowDraftCandidate('没有花括号'), null)
  const draftJson = JSON.stringify({ name: '草稿', description: 'd', flow: { name: 'a', task: 't', outcomes: [] }, resources: [], permissions: [] })
  const example = JSON.stringify({ name: '示例', task: 't' })
  assert.equal(pickWorkflowDraftCandidate(example + ' ' + draftJson).value.name, '草稿')
  assert.equal(pickWorkflowDraftCandidate(draftJson + ' ' + example).value.name, '草稿')
})

test('工作流草稿：提示词要求 flow 节点树，模型返回嵌套 flow 时归一化返回且丢弃多余字段', async () => {
  const calls = []
  const llm = { async *stream(options) { calls.push(options); yield { type: 'text-delta', text: JSON.stringify({ name: '草稿', description: '读源码', flow: { name: '读取并梳理代码', task: '读取源码目录，梳理模块结构与入口，输出要点清单', id: 'should-drop', outcomes: [{ label: '梳理完成', next: { name: '分析改进点', task: '基于梳理结果分析可改进之处', id: 'drop-too', outcomes: [{ label: '分析完成', next: null, newSession: true }] } }, { label: '无法读取', next: null, newSession: true }] }, resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] }) }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const ctx = { get: name => name === 'llm' ? llm : undefined }
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: '读源码', resources: [{ id: 'source', name: '源码', kind: 'local', ceiling: [{ action: 'read' }], actions: ['read'] }], actions: { read: { label: '读取' } } })
  assert.deepEqual(draft.flow, {
    name: '读取并梳理代码',
    task: '读取源码目录，梳理模块结构与入口，输出要点清单',
    outcomes: [
      { label: '梳理完成', next: { name: '分析改进点', task: '基于梳理结果分析可改进之处', outcomes: [{ label: '分析完成', next: null, newSession: true }] }, newSession: false },
      { label: '无法读取', next: null, newSession: true },
    ],
  })
  const system = calls[0].system
  assert.match(system, /"flow":节点流程树/)
  assert.match(system, /outcomes/)
  assert.match(system, /newSession/)
  assert.match(system, /启动节点/)
  assert.match(system, /至少一条结论/)
  assert.match(system, /示例 flow/)
  assert.match(system, /而不是只输出名称和简介/)
  assert.match(system, /整个回复只能有这一个 JSON 对象/)
})

test('工作流草稿：flow 缺失或畸形时归一化为空且不阻断，保存沿用现有行为', async t => {
  const ctxFor = text => ({ get: name => name === 'llm' ? { async *stream() { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } } } } : undefined })
  const selection = { provider: 'p', model: 'm' }; const input = { description: 'x', resources: [] }
  const missing = await composeWorkflowDraft(ctxFor(JSON.stringify({ name: 'n', description: 'd', resources: [], permissions: [] })), selection, input)
  assert.equal(missing.flow, null)
  const malformed = await composeWorkflowDraft(ctxFor(JSON.stringify({ name: 'n', description: 'd', flow: ['坏', 1], resources: [], permissions: [] })), selection, input)
  assert.equal(malformed.flow, null)
  const stringFlow = await composeWorkflowDraft(ctxFor(JSON.stringify({ name: 'n', description: 'd', flow: '字符串', resources: [], permissions: [] })), selection, input)
  assert.equal(stringFlow.flow, null)
  const { config } = await readyNode(t, { extra: { workflowComposer: async () => ({ name: '读源码', description: '读取', resources: ['source'], permissions: [] }) } })
  const result = await config.composeWorkflow('读源码')
  assert.equal(result.draft.flow, null)
  assert.equal(result.note.includes('节点流程'), false)
  const saved = await config.saveWorkflow({ ...result.draft, flow: '畸形' })
  assert.equal(saved.draft.flow, null)
})

test('composeWorkflow 保留并归一化模型 flow，保存发布后 flow 仍在', async t => {
  const { config } = await readyNode(t, {
    extra: {
      workflowComposer: async () => ({
        name: '读码并总结', description: '读取源码并汇总结论',
        resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }],
        flow: {
          name: '读取源码', task: '读取源码目录并梳理结构',
          outcomes: [
            { label: '读取完成', next: { name: '汇总结论', task: '汇总读取结果', outcomes: [{ label: '完成', next: null, newSession: false }] } },
            { label: '读取失败', next: null, newSession: false },
          ],
        },
      }),
    },
  })
  const result = await config.composeWorkflow('读取源码并总结')
  assert.equal(result.draft.flow.name, '读取源码')
  assert.equal(result.draft.flow.outcomes[0].next.name, '汇总结论')
  assert.equal(result.draft.flow.outcomes[0].newSession, false)
  assert.match(result.note, /节点流程/)
  const saved = await config.saveWorkflow({ ...result.draft })
  assert.equal(saved.draft.flow.outcomes[0].next.name, '汇总结论')
  await config.checkWorkflow(saved.id)
  const published = await config.publishWorkflow(saved.id)
  assert.equal(published.published.flow.outcomes[0].label, '读取完成')
  const view = (await config.workflowsView()).workflows.find(item => item.id === saved.id)
  assert.equal(view.draft.flow.outcomes[0].next.outcomes[0].label, '完成')
})

test('模型自检读取 finish reason：error 与 aborted 不通过，max-tokens 可达，无 finish 不通过', async () => {
  const probeFor = chunks => createDshModelAccess({ get: name => name === 'llm' ? { async *stream() { for (const chunk of chunks) yield chunk } } : undefined }).probe({ provider: 'p', model: 'm' })
  const error = await probeFor([{ type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'reasoning effort not supported' } } }])
  assert.equal(error.ok, false)
  assert.match(error.message, /模型调用失败：reasoning effort not supported（UNSUPPORTED_REASONING_EFFORT）/)
  assert.match(error.message, /在节点配置中把推理强度留空或改为模型支持的值/)
  const aborted = await probeFor([{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'request aborted' } } }])
  assert.equal(aborted.ok, false)
  assert.match(aborted.message, /模型调用已中止：request aborted（ABORTED）/)
  const capped = await probeFor([{ type: 'finish', reason: { kind: 'max-tokens' } }])
  assert.deepEqual(capped, { ok: true, message: '模型已响应，但达到探测输出上限。' })
  const unfinished = await probeFor([{ type: 'text-delta', text: 'OK' }])
  assert.deepEqual(unfinished, { ok: false, message: '模型流没有正常结束。' })
  const stopped = await probeFor([{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }])
  assert.deepEqual(stopped, { ok: true, message: '模型返回了完整响应。' })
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

test('工作流任务提示词模板：随草稿归一保存，未传保留，null 或空结构清除，发布冻结', async t => {
  const { config } = await readyNode(t)
  const template = { prompt: '在 {{branch}} 上完成修复', extra: '多余字段丢弃', inputs: [{ label: 'branch', hint: '目标分支', default: 'main', required: true }, { label: ' branch ', hint: 'trim 后重复' }, { label: '   ', hint: '空标签丢弃' }, '坏项', { label: 'mode', defaultValue: 'fast', default: 'slow', required: 'yes' }] }
  const normalized = { prompt: '在 {{branch}} 上完成修复', inputs: [{ label: 'branch', hint: '目标分支', defaultValue: 'main', required: true }, { label: 'mode', hint: '', defaultValue: 'fast', required: false }] }
  const saved = await config.saveWorkflow({ name: '带模板流程', description: '含发起模板', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }], taskPromptTemplate: template })
  assert.deepEqual(saved.draft.taskPromptTemplate, normalized)
  const kept = await config.saveWorkflow({ id: saved.id, name: '带模板流程改名' }, { expectedRevision: saved.draft.revision })
  assert.deepEqual(kept.draft.taskPromptTemplate, normalized, '未传字段保留原模板')
  const cleared = await config.saveWorkflow({ id: kept.id, taskPromptTemplate: null }, { expectedRevision: kept.draft.revision })
  assert.equal(cleared.draft.taskPromptTemplate, null)
  const junk = await config.saveWorkflow({ id: cleared.id, taskPromptTemplate: '不是对象' }, { expectedRevision: cleared.draft.revision })
  assert.equal(junk.draft.taskPromptTemplate, null, '非法结构按清除处理')
  const restored = await config.saveWorkflow({ id: junk.id, taskPromptTemplate: template }, { expectedRevision: junk.draft.revision })
  assert.deepEqual(restored.draft.taskPromptTemplate, normalized)
  const emptied = await config.saveWorkflow({ id: restored.id, taskPromptTemplate: { prompt: '   ', inputs: [{ label: '' }] } }, { expectedRevision: restored.draft.revision })
  assert.equal(emptied.draft.taskPromptTemplate, null, '空结构与 null 一样清除')
  const withTpl = await config.saveWorkflow({ id: emptied.id, taskPromptTemplate: { prompt: '发布时模板', inputs: [] } }, { expectedRevision: emptied.draft.revision })
  const published = await config.publishWorkflow(withTpl.id)
  assert.deepEqual(published.published.taskPromptTemplate, { prompt: '发布时模板', inputs: [] })
  const resaved = await config.saveWorkflow({ id: withTpl.id, taskPromptTemplate: { prompt: '发布后草稿模板', inputs: [] } }, { expectedRevision: withTpl.draft.revision })
  assert.deepEqual(resaved.draft.taskPromptTemplate, { prompt: '发布后草稿模板', inputs: [] })
  const record = config.state.workflows.records[withTpl.id]
  assert.deepEqual(record.published.taskPromptTemplate, { prompt: '发布时模板', inputs: [] }, '重发草稿不覆盖已发布模板')
  const shown = (await config.workflowsView()).workflows.find(item => item.id === withTpl.id)
  assert.deepEqual(shown.published.taskPromptTemplate, { prompt: '发布时模板', inputs: [] })
  assert.deepEqual(shown.draft.taskPromptTemplate, { prompt: '发布后草稿模板', inputs: [] })
  const withTemplateId = await config.saveWorkflow({ ...shown.draft, templateId: 'probe' }, { expectedRevision: resaved.draft.revision })
  assert.equal(withTemplateId.draft.templateId, undefined, '新增字段不影响旧 templateId 丢弃语义')
})

test('任务提示词模板不进入执行计划、admit 结果与任务 work 快照', async t => {
  const { config, root } = await readyNode(t)
  const saved = await config.saveWorkflow({ name: '模板不外泄', description: '模板只辅助发起', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }], taskPromptTemplate: { prompt: '勿入执行', inputs: [{ label: 'branch', default: 'main' }] } })
  await config.checkWorkflow(saved.id)
  await config.publishWorkflow(saved.id)
  const planned = config.planWorkflowForCaller({ callerNodeId: 'node-test', workflowName: '模板不外泄', explicit: true })
  assert.equal(planned.ok, true)
  assert.equal(JSON.stringify(planned.plan).includes('taskPromptTemplate'), false)
  assert.equal(JSON.stringify(planned.plan).includes('勿入执行'), false)
  const admitted = await config.admit({ workflowId: saved.id, mode: 'local' })
  assert.equal(JSON.stringify(admitted).includes('taskPromptTemplate'), false)
  assert.equal(JSON.stringify(admitted).includes('勿入执行'), false)
  const node = new NodeService({ rootDir: join(root, 'tpl-leak-node') })
  await node.init(); t.after(() => node.dispose())
  node.workflowGate = input => config.admit(input)
  node.workRunner = async () => ({ summary: '执行完成', artifacts: [] })
  const task = await node.createTask({ title: '带模板工作流任务', description: '执行不应看到模板', workflowId: saved.id, mode: 'local' })
  const done = await node.waitForTask(task.taskId)
  assert.equal(done.status, 'succeeded')
  const stored = JSON.parse(await readFile(join(node.tasksDir, task.taskId, 'task.json'), 'utf8'))
  assert.equal(JSON.stringify(stored).includes('勿入执行'), false, '任务快照不携带模板文本')
  assert.equal(JSON.stringify(stored).includes('taskPromptTemplate'), false, '任务快照不携带模板字段')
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
  assert.equal(done.selfChecked, true)
  assert.equal(done.mode, 'local')
  assert.equal(done.autoRoute, undefined, '工作流任务不自动转发')
  assert.equal(received.length, 1)
  assert.equal(received[0].title, '执行工作流')
  assert.equal(received[0].description, '读取源码并总结')
  assert.deepEqual(received[0].resources, [{ id: 'source', name: '源码', kind: 'local', locator: repo }], 'worker 只收到工作流选中的资源')
  assert.equal(received[0].resources.some(item => item.id === 'extra'), false)
  await assert.rejects(() => config.admit({ workflowId: draft.id, mode: 'network' }), error => error.code === 'WORKFLOW_REMOTE_UNSUPPORTED')
})

test('模型绑定不可用时工作流自检记为 advisory 提示项，仍未完全通过但不阻断保存与发布', async t => {
  const { config } = await makeConfig(t, { probe: model => model.model !== 'fixed-model' })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, model: { mode: 'fixed', provider: 'fixed', model: 'fixed-model', reasoningEffort: '' } }, { expectedRevision: view.desired.revision })
  await config.checkNode()
  await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal((await config.nodeStatus()).state, 'degraded')
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: [], permissions: [] })
  const check = await config.checkWorkflow(draft.id)
  assert.equal(check.ok, false)
  const modelBlocker = check.blockers.find(item => item.code === 'MODEL_BINDING_UNAVAILABLE')
  assert.ok(modelBlocker)
  assert.equal(modelBlocker.advisory, true)
  assert.equal(check.blockers.some(item => /模板/.test(item.message || '')), false, '提示文案不再提执行模板')
  const published = await config.publishWorkflow(draft.id)
  assert.equal(published.selfChecked, false)
  assert.equal(published.availability.available, true)
})

test('资源未自检与动作未验证是 advisory 提示，结构性问题仍是阻断项', async t => {
  const { config, root } = await makeConfig(t)
  const repo = join(root, 'unchecked-repo'); await mkdir(repo, { recursive: true })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, resources: [{ id: 'source', name: '源码', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }, { action: 'edit_workspace', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  await config.apply({ expectedRevision: saved.desired.revision })
  const unchecked = await config.saveWorkflow({ name: '未验证动作', description: '需要写入验证', resources: ['source'], permissions: [{ resourceId: 'source', action: 'edit_workspace', required: true }] })
  const evaluation = await config.evaluateWorkflow(unchecked.draft)
  assert.equal(evaluation.ok, false)
  assert.equal(evaluation.blockers.every(item => item.advisory === true), true, '未验证来源的阻断项都是提示')
  assert.ok(evaluation.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE' && /尚未自检/.test(item.message)))
  const structural = await config.evaluateWorkflow({ name: '缺资源', description: 'd', resources: ['ghost'], permissions: [{ resourceId: 'ghost', action: 'read', required: true }] })
  assert.equal(structural.ok, false)
  assert.equal(structural.blockers.some(item => item.code === 'RESOURCE_NOT_FOUND' && item.advisory === undefined), true)
  assert.equal(structural.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE' && item.advisory === undefined), true)
  assert.ok(repo.length > 0)
})

test('工作流选中的资源不在生效配置时自检阻断', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '丢失资源', description: '引用不存在的资源', resources: ['ghost'], permissions: [] })
  const check = await config.checkWorkflow(draft.id)
  assert.equal(check.ok, false)
  assert.ok(check.blockers.some(item => item.code === 'RESOURCE_NOT_FOUND' && item.resourceId === 'ghost'))
})

test('AI 草稿提议新资源：无效提案被过滤，权限引用跟随提案校验', async t => {
  let captured = null
  const { config } = await readyNode(t, {
    extra: {
      workflowComposer: async input => {
        captured = input
        return {
          name: '构建发布', description: '读取源码并提交发布仓库',
          resources: ['source', 'new-1', 'no-loc', '-lead'],
          permissions: [
            { resourceId: 'source', action: 'read', required: true },
            { resourceId: 'new-1', action: 'read', required: true },
            { resourceId: 'new-1', action: 'deploy', required: true },
            { resourceId: 'no-loc', action: 'read', required: true },
          ],
          proposedResources: [
            { key: 'new-1', name: '发布仓库', kind: 'git', locator: 'https://example.com/repo.git', auth: { method: 'token', username: 'bot' }, ceiling: [{ action: 'read', scope: {} }, { action: 'publish_branch', scope: {} }, { action: 'deploy', scope: {} }] },
            { key: 'new-1', name: '重复 key', kind: 'git', locator: 'https://example.com/other.git', ceiling: [] },
            { key: 'no-loc', name: '缺地址', kind: 'git', ceiling: [] },
            { key: 'rel-path', name: '相对路径', kind: 'local', locator: 'relative/dir', ceiling: [] },
            { key: 'cred', name: '带凭据', kind: 'git', locator: 'https://example.com/x.git', auth: { method: 'token', token: 'glpat-should-be-dropped' }, ceiling: [] },
            { key: 'source', name: '撞已有 id', kind: 'git', locator: 'https://example.com/y.git', ceiling: [] },
            { key: '-lead', name: '非法 key', kind: 'git', locator: 'https://example.com/z.git', ceiling: [] },
            { key: 'docker-1', name: '未知类型', kind: 'docker', locator: 'docker.io/x', ceiling: [] },
          ],
        }
      },
    },
  })
  const result = await config.composeWorkflow('读取源码并提交')
  assert.equal(result.draft.name, '构建发布')
  assert.deepEqual(result.draft.resources, ['source', 'new-1'])
  assert.deepEqual(result.draft.permissions, [
    { resourceId: 'source', action: 'read', scope: {}, required: true },
    { resourceId: 'new-1', action: 'read', scope: {}, required: true },
  ])
  assert.deepEqual(result.draft.proposedResources, [{ key: 'new-1', name: '发布仓库', kind: 'git', locator: 'https://example.com/repo.git', auth: { method: 'token', username: 'bot' }, ceiling: [{ action: 'read', scope: {} }, { action: 'publish_branch', scope: {} }] }])
  assert.equal(captured.resourceTypes.git.label, 'Git')
  assert.equal(JSON.stringify(captured).includes('credentialRef'), false)
  assert.match(result.note, /提议的新资源会在发布或自检时写入节点配置/)
})

test('保存草稿把有效提案创建为节点资源并绑定真实 ID，重复保存不重复创建', async t => {
  const { config, root } = await readyNode(t)
  const desiredBefore = config.state.node.desired.revision
  const appliedBefore = config.state.node.applied.revision
  const saved = await config.saveWorkflow({
    name: '构建发布', description: '读取源码并提交发布仓库',
    resources: ['source', 'new-1', 'bad'],
    permissions: [
      { resourceId: 'source', action: 'read', required: true },
      { resourceId: 'new-1', action: 'read', scope: {}, required: true },
      { resourceId: 'new-1', action: 'publish_branch', scope: {}, required: true },
      { resourceId: 'bad', action: 'read', required: true },
    ],
    proposedResources: [
      { key: 'new-1', name: '发布仓库', kind: 'git', locator: 'https://example.com/repo.git', auth: { method: 'token', username: 'bot' }, ceiling: [{ action: 'read', scope: {} }, { action: 'publish_branch', scope: {} }, { action: 'deploy', scope: {} }] },
      { key: 'bad', name: '未知类型', kind: 'docker', locator: 'docker.io/x', ceiling: [] },
    ],
  })
  assert.equal(saved.draft.proposedResources, undefined)
  const newId = saved.draft.resources.find(id => id !== 'source')
  assert.match(newId, /^resource-[0-9a-f-]+$/)
  assert.deepEqual(saved.draft.resources, ['source', newId])
  assert.deepEqual(saved.draft.permissions.map(item => [item.resourceId, item.action]), [['source', 'read'], [newId, 'read'], [newId, 'publish_branch']])
  assert.equal(config.state.node.desired.revision, desiredBefore + 1)
  assert.equal(config.state.node.applied.revision, appliedBefore)
  const created = config.state.node.desired.resources.find(resource => resource.id === newId)
  assert.equal(created.name, '发布仓库')
  assert.equal(created.kind, 'git')
  assert.equal(created.locator, 'https://example.com/repo.git')
  assert.equal(created.auth.method, 'token')
  assert.equal(created.auth.username, '', '令牌方式不保留用户名')
  assert.equal(created.auth.credentialRef, 'node-resource-' + newId)
  assert.deepEqual(created.ceiling.map(grant => grant.action), ['read', 'publish_branch'])
  assert.equal(config.state.node.applied.resources.some(resource => resource.id === newId), false)
  const persisted = JSON.parse(await readFile(join(root, 'configuration.json'), 'utf8'))
  assert.equal(persisted.node.desired.resources.some(resource => resource.id === newId), true)
  const resaved = await config.saveWorkflow({ ...saved.draft }, { expectedRevision: saved.draft.revision })
  assert.equal(config.state.node.desired.resources.filter(resource => resource.id === newId).length, 1)
  assert.equal(config.state.node.desired.revision, desiredBefore + 1)
  assert.deepEqual(resaved.draft.resources, saved.draft.resources)
})

test('保存失败不留半成品：校验失败时提案不写入节点配置，凭据字段提案被过滤', async t => {
  const { config, root } = await readyNode(t)
  const desiredBefore = config.state.node.desired.revision
  await assert.rejects(() => config.saveWorkflow({ name: '空说明', description: '', resources: ['new-1'], proposedResources: [{ key: 'new-1', name: '仓库', kind: 'git', locator: 'https://example.com/r.git', ceiling: [] }] }), error => error.code === 'WORKFLOW_DESCRIPTION_REQUIRED')
  assert.equal(config.state.node.desired.revision, desiredBefore)
  assert.equal(Object.keys(config.state.workflows.records).length, 0)
  assert.equal((await readFile(join(root, 'configuration.json'), 'utf8')).includes('new-1'), false)
  const saved = await config.saveWorkflow({
    name: '仅已有资源', description: '读取源码',
    resources: ['source', 'cred-1', 'source'],
    permissions: [{ resourceId: 'source', action: 'read', required: true }, { resourceId: 'cred-1', action: 'read', required: true }],
    proposedResources: [
      { key: 'cred-1', name: '带凭据', kind: 'git', locator: 'https://example.com/x.git', auth: { method: 'token', password: 'should-be-dropped' }, ceiling: [] },
      { key: 'source', name: '撞已有 id', kind: 'git', locator: 'https://example.com/y.git', ceiling: [] },
    ],
  })
  assert.deepEqual(saved.draft.resources, ['source'])
  assert.equal(config.state.node.desired.revision, desiredBefore)
  assert.equal(config.state.node.desired.resources.length, 1)
})

test('提议资源未生效或自检失败也能发布；补凭据自检通过后发布版本自检完成', async t => {
  const { config, root, secrets } = await readyNode(t)
  const repo2 = join(root, 'deploy-dir'); await mkdir(repo2, { recursive: true })
  const saved = await config.saveWorkflow({
    name: '提交发布', description: '读取并提交发布目录',
    resources: ['source', 'new-1'],
    permissions: [
      { resourceId: 'source', action: 'read', required: true },
      { resourceId: 'new-1', action: 'read', scope: {}, required: true },
    ],
    proposedResources: [{ key: 'new-1', name: '发布目录', kind: 'local', locator: repo2, auth: { method: 'token', username: 'bot' }, ceiling: [{ action: 'read', scope: {} }] }],
  })
  const newId = saved.draft.resources.find(id => id !== 'source')
  const unchecked = await config.publishWorkflow(saved.id)
  assert.equal(unchecked.selfChecked, false)
  assert.equal(unchecked.availability.available, true)
  assert.equal(unchecked.availability.selfChecked, false)
  assert.ok(unchecked.availability.blockers.some(item => item.code === 'WORKFLOW_NOT_CHECKED'))
  assert.deepEqual(unchecked.availability.effective, [])
  const firstCheck = await config.checkWorkflow(saved.id)
  assert.equal(firstCheck.ok, false)
  assert.ok(firstCheck.blockers.some(item => item.code === 'RESOURCE_NOT_FOUND' && item.resourceId === newId))
  const failedPublish = await config.publishWorkflow(saved.id)
  assert.equal(failedPublish.selfChecked, false)
  assert.ok(failedPublish.availability.blockers.some(item => item.code === 'RESOURCE_NOT_FOUND'))
  assert.deepEqual(failedPublish.availability.effective, [])
  const view = await config.nodeView()
  const checked = await config.checkNode()
  assert.equal(checked.canStart, true)
  assert.equal(checked.resources[newId].status, 'blocked')
  assert.equal(checked.resources[newId].message, '尚未保存登录凭据。')
  await config.apply({ expectedRevision: view.desired.revision })
  const blockedCheck = await config.checkWorkflow(saved.id)
  assert.equal(blockedCheck.ok, false)
  assert.ok(blockedCheck.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE' && item.resourceId === newId))
  const blockedPublish = await config.publishWorkflow(saved.id)
  assert.equal(blockedPublish.selfChecked, false)
  assert.ok(blockedPublish.availability.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE'))
  const allowedWhileUnchecked = config.authorizeAction({ workflowId: saved.id, workflowRevision: 1, resourceId: newId, action: 'read', scope: {} })
  assert.equal(allowedWhileUnchecked.allowed, true, '资源未验证不再拒绝授权')
  assert.equal(allowedWhileUnchecked.code, 'ALLOWED')
  const blockedAdmission = await config.admit({ workflowId: saved.id, mode: 'local' })
  assert.equal(blockedAdmission.selfChecked, false)
  assert.deepEqual(blockedAdmission.effectivePermissions, [])
  await config.confirmConfig({ config: config.state.node.desired, expectedRevision: config.state.node.desired.revision, resourceSecrets: { [newId]: 'deploy-token' } })
  assert.equal(secrets.values.get('node-resource-' + newId), 'deploy-token')
  await config.checkNode()
  const resourceCheck = await config.checkResource(newId)
  assert.equal(resourceCheck.status, 'ok')
  const readyCheck = await config.checkWorkflow(saved.id)
  assert.equal(readyCheck.ok, true)
  const readyView = await config.publishWorkflow(saved.id)
  assert.ok(config.state.workflows.records[saved.id].published)
  assert.equal(readyView.selfChecked, true)
  assert.equal(readyView.availability.selfChecked, true)
  const admission = await config.admit({ workflowId: saved.id, mode: 'local' })
  assert.equal(admission.selfChecked, true)
  assert.deepEqual(admission.effectivePermissions.map(item => item.resourceId).sort(), ['source', newId].sort())
})

test('生成输入不含凭据值与凭据引用', async t => {
  let captured = null
  const { config, root } = await makeConfig(t, {
    extra: {
      commandRunner: async () => ({ ok: true, stdout: 'refs', stderr: '' }),
      workflowComposer: async input => { captured = input; return { name: '读取', description: '读取仓库', resources: [], permissions: [] } },
    },
  })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, resources: [{ id: 'tokres', name: '私有仓库', kind: 'git', locator: 'https://example.com/r.git', auth: { method: 'token', username: 'bot' }, ceiling: [{ action: 'read', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  const check = await config.checkNode()
  assert.equal(check.resources.tokres.status, 'blocked')
  await config.apply({ expectedRevision: saved.desired.revision })
  await config.confirmConfig({ config: config.state.node.desired, expectedRevision: saved.desired.revision, resourceSecrets: { tokres: 'super-secret-token-value' } })
  await config.checkResource('tokres')
  await config.composeWorkflow('读取一下私有仓库')
  const inputText = JSON.stringify(captured)
  assert.equal(inputText.includes('super-secret-token-value'), false)
  assert.equal(inputText.includes('node-resource-'), false)
  assert.equal(inputText.includes('credentialRef'), false)
  assert.equal(inputText.includes('"auth"'), false)
  assert.deepEqual(captured.resources.map(resource => resource.id), ['tokres'])
  const persisted = await readFile(join(root, 'configuration.json'), 'utf8')
  assert.equal(persisted.includes('super-secret-token-value'), false)
})

test('生成输入独立上限：4000 以上完整传给模型，超过 20000 明确报错，输出说明仍限 4000', async () => {
  const calls = []
  const llm = { async *stream(options) { calls.push(options); yield { type: 'text-delta', text: JSON.stringify({ name: 'n', description: 'd', resources: [], permissions: [] }) }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const ctx = { get: name => name === 'llm' ? llm : undefined }
  const long = 'a'.repeat(8000)
  const draft = await composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: long, resources: [], actions: {} })
  assert.equal(draft.description, 'd')
  assert.equal(calls.length, 1)
  assert.match(calls[0].system, /绝不能输出任何凭据值/)
  const user = JSON.parse(calls[0].messages[0].content[0].text)
  assert.equal(user.request, long)
  await assert.rejects(() => composeWorkflowDraft(ctx, { provider: 'p', model: 'm' }, { description: 'b'.repeat(20001), resources: [], actions: {} }), error => error.message.includes('生成输入超过 20000 字符上限（当前 20001）'))
  const longOutput = { async *stream() { yield { type: 'text-delta', text: JSON.stringify({ name: 'n', description: 'c'.repeat(5000), resources: [], permissions: [] }) }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const capped = await composeWorkflowDraft({ get: name => name === 'llm' ? longOutput : undefined }, { provider: 'p', model: 'm' }, { description: 'x', resources: [], actions: {} })
  assert.equal(capped.description.length, 4000)
})

test('发布后同修订补自检会更新已发布版本的自检状态', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  await config.publishWorkflow(draft.id)
  assert.equal(config.state.workflows.checks[draft.id].published, null)
  assert.equal((await config.workflowsView()).workflows[0].selfChecked, false)
  const check = await config.checkWorkflow(draft.id)
  assert.equal(check.ok, true)
  const checks = config.state.workflows.checks[draft.id]
  assert.equal(checks.published.revision, 1)
  assert.equal(checks.published.ok, true)
  const record = config.state.workflows.records[draft.id]
  const availability = config.workflowAvailability(record)
  assert.equal(availability.available, true)
  assert.equal(availability.selfChecked, true)
  assert.equal((await config.workflowsView()).workflows[0].selfChecked, true)
  const admission = await config.admit({ workflowId: draft.id, mode: 'local' })
  assert.equal(admission.selfChecked, true)
  assert.deepEqual(admission.effectivePermissions.map(item => item.action), ['read'])
  const allowed = config.authorizeAction({ workflowId: draft.id, workflowRevision: 1, resourceId: 'source', action: 'read', scope: {} })
  assert.equal(allowed.allowed, true)
})

test('草稿改动后自检只更新草稿，不误同步旧发布版本', async t => {
  const { config } = await readyNode(t)
  const draft = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  await config.checkWorkflow(draft.id)
  await config.publishWorkflow(draft.id)
  const publishedBefore = config.state.workflows.checks[draft.id].published
  const edited = await config.saveWorkflow({ ...draft.draft, name: '改草稿' }, { expectedRevision: draft.draft.revision })
  assert.equal(edited.draft.revision, 2)
  const checked = await config.checkWorkflow(edited.id)
  assert.equal(checked.revision, 2)
  const checks = config.state.workflows.checks[draft.id]
  assert.equal(checks.draft.revision, 2)
  assert.equal(checks.published.revision, 1)
  assert.equal(checks.published.checkedAt, publishedBefore.checkedAt)
  const view = (await config.workflowsView()).workflows[0]
  assert.equal(view.selfChecked, true)
  assert.equal(view.availability.selfChecked, true)
  const staleDraftAdmit = await config.admit({ workflowId: draft.id, mode: 'local' })
  assert.equal(staleDraftAdmit.selfChecked, true)
})

test('selfCheckCompleted 反映当前生效修订的自检状态', async t => {
  const { config } = await makeConfig(t)
  assert.equal(config.selfCheckCompleted(), false)
  const view = await config.nodeView()
  await config.saveDesired({ ...view.desired, name: '待自检节点' }, { expectedRevision: view.desired.revision })
  assert.equal(config.selfCheckCompleted(), false)
  await config.checkNode()
  assert.equal(config.selfCheckCompleted(), false)
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  assert.equal(config.selfCheckCompleted(), true)
})

test('固定模型不可用时自检降级，selfCheckCompleted 为 false', async t => {
  const { config } = await makeConfig(t, { probe: model => model.model !== 'fixed-model' })
  const view = await config.nodeView()
  await config.saveDesired({ ...view.desired, model: { mode: 'fixed', provider: 'fixed', model: 'fixed-model', reasoningEffort: '' } }, { expectedRevision: view.desired.revision })
  const check = await config.checkNode()
  assert.equal(check.canStart, true)
  assert.equal(check.ok, false)
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  assert.equal(config.selfCheckCompleted(), false)
})

test('flow 静默归一化：只 trim 与截断，异常结构归为空或默认值，不阻断保存', async t => {
  const { config } = await readyNode(t)
  const flow = {
    name: '  发布检查  ',
    task: '   检查源码并给出结论   ',
    outcomes: [
      { label: ' 通过 ', next: { name: ' 复核 ', task: '复核结论', outcomes: [{ label: '完成', next: null, newSession: false }] }, newSession: false },
      { label: '通过', next: null, newSession: true },
      '不是对象',
      null,
      { label: '失败', next: [], newSession: 'yes' },
    ],
  }
  const saved = await config.saveWorkflow({ name: '流程工作流', description: '按节点树执行', resources: [], permissions: [], flow })
  assert.equal(saved.draft.flow.name, '发布检查')
  assert.equal(saved.draft.flow.task, '检查源码并给出结论')
  assert.equal(saved.draft.flow.outcomes.length, 3)
  assert.equal(saved.draft.flow.outcomes[0].label, '通过')
  assert.equal(saved.draft.flow.outcomes[0].newSession, false)
  assert.equal(saved.draft.flow.outcomes[0].next.name, '复核')
  assert.equal(saved.draft.flow.outcomes[0].next.task, '复核结论')
  assert.equal(saved.draft.flow.outcomes[0].next.outcomes[0].label, '完成')
  assert.equal(saved.draft.flow.outcomes[0].next.outcomes[0].next, null)
  assert.equal(saved.draft.flow.outcomes[1].label, '通过')
  assert.equal(saved.draft.flow.outcomes[1].newSession, true)
  assert.equal(saved.draft.flow.outcomes[1].next, null)
  assert.equal(saved.draft.flow.outcomes[2].label, '失败')
  assert.equal(saved.draft.flow.outcomes[2].next, null)
  assert.equal(saved.draft.flow.outcomes[2].newSession, false)

  const truncated = await config.saveWorkflow({ name: '截断检查', description: 'd', resources: [], permissions: [], flow: { name: 'n'.repeat(200), task: 'x'.repeat(20001), outcomes: [{ label: 'l'.repeat(200), next: null, newSession: false }] } })
  assert.equal(truncated.draft.flow.name.length, 160)
  assert.equal(truncated.draft.flow.task.length, 20000)
  assert.equal(truncated.draft.flow.outcomes[0].label.length, 160)

  const cleared = await config.saveWorkflow({ name: '异常结构', description: 'd', resources: [], permissions: [], flow: [] })
  assert.equal(cleared.draft.flow, null)

  let deep = { name: 'depth-0', task: 't', outcomes: [] }
  for (let index = 1; index <= 40; index++) deep = { name: 'depth-' + index, task: 't', outcomes: [{ label: 'l', next: deep, newSession: false }] }
  const deepSaved = await config.saveWorkflow({ name: '深嵌套', description: 'd', resources: [], permissions: [], flow: deep })
  let node = deepSaved.draft.flow
  let hops = 0
  while (node && node.outcomes && node.outcomes[0] && node.outcomes[0].next) { node = node.outcomes[0].next; hops++ }
  assert.equal(hops, 32)
  assert.equal(node.name, 'depth-8')
})

test('flow 编辑语义：未传保留上一个，显式 null 清除，新工作流默认 null', async t => {
  const { config } = await readyNode(t)
  const flow = { name: '根', task: '根任务', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const first = await config.saveWorkflow({ name: '流程', description: 'd', resources: [], permissions: [], flow })
  const edited = await config.saveWorkflow({ id: first.id, name: '流程改名', description: 'd', expectedRevision: first.draft.revision })
  assert.equal(edited.draft.flow.name, '根')
  assert.equal(edited.draft.flow.outcomes[0].label, '完成')
  const cleared = await config.saveWorkflow({ id: first.id, name: '流程改名', description: 'd', expectedRevision: edited.draft.revision, flow: null })
  assert.equal(cleared.draft.flow, null)
  const plain = await config.saveWorkflow({ name: '无节点树', description: 'd', resources: [], permissions: [] })
  assert.equal(plain.draft.flow, null)
})

test('flow 经保存、发布与 admit 进入任务 work 并传给执行器，无 flow 任务不受影响', async t => {
  const { config, root } = await readyNode(t)
  const flow = {
    name: '根节点', task: '根任务',
    outcomes: [{ label: '继续', next: { name: '下一节点', task: '下一节点任务', outcomes: [{ label: '完成', next: null, newSession: false }] }, newSession: true }],
  }
  const draft = await config.saveWorkflow({ name: '流程工作流', description: '按节点树执行', resources: [], permissions: [], flow })
  await config.checkWorkflow(draft.id)
  await config.publishWorkflow(draft.id)
  const plainDraft = await config.saveWorkflow({ name: '普通工作流', description: '单轮执行', resources: [], permissions: [] })
  await config.checkWorkflow(plainDraft.id)
  await config.publishWorkflow(plainDraft.id)

  const node = new NodeService({ rootDir: join(root, 'flow-pipeline-node'), defaultConfig: { enabled: true, host: '127.0.0.1', port: 0 } })
  await node.init()
  node.workflowGate = input => config.admit(input)
  const received = []
  node.workRunner = async work => { received.push(work); return { summary: '执行完成', artifacts: [] } }

  const flowTask = await node.createTask({ title: '执行流程', description: '任务描述', workflowId: draft.id, mode: 'local' })
  const flowDone = await node.waitForTask(flowTask.taskId)
  assert.equal(flowDone.status, 'succeeded')
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].flow, flow)
  const stored = JSON.parse(await readFile(join(node.tasksDir, flowTask.taskId, 'task.json'), 'utf8'))
  assert.deepEqual(stored.work.flow, flow)

  const plainTask = await node.createTask({ title: '普通任务', description: '任务描述', workflowId: plainDraft.id, mode: 'local' })
  const plainDone = await node.waitForTask(plainTask.taskId)
  assert.equal(plainDone.status, 'succeeded')
  assert.equal(received.length, 2)
  assert.equal(received[1].flow, null)

  const admission = await config.admit({ workflowId: draft.id, mode: 'local' })
  assert.deepEqual(admission.flow, flow)
  admission.flow.outcomes[0].next.name = '被篡改'
  assert.equal(config.state.workflows.records[draft.id].published.flow.outcomes[0].next.name, '下一节点')
})

test('localCapabilityContext 来自 applied 配置并暴露环境、资源与工作流，不含任何凭据', async t => {
  const { config, root, secrets } = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: true, stdout: '', stderr: '' }) } })
  const repoDir = join(root, 'repo')
  await mkdir(repoDir, { recursive: true })
  const view = await config.nodeView()
  const candidate = {
    ...view.desired,
    name: '构建节点',
    description: '日常构建与打包',
    resources: [
      { id: 'local-src', name: '源码', kind: 'local', locator: repoDir, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] },
      { id: 'git-remote', name: '风控仓库', kind: 'git', locator: 'http://git.example/risk.git', auth: { method: 'token' }, ceiling: [{ action: 'read', scope: {} }] },
    ],
  }
  const confirmed = await config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { 'git-remote': 'git-secret-value-DoNotLeak' } })
  assert.equal(confirmed.resourceSecrets['git-remote'].configured, true)
  assert.equal(confirmed.resourceSecrets['git-remote'].revision, 1)
  assert.equal(confirmed.resourceSecrets['local-src'].configured, false)
  const check = await config.checkNode()
  assert.equal(check.canStart, true)
  const flow = { name: '构建', task: '构建客户端', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const draft = await config.saveWorkflow({ name: '打包流程', description: '构建并打包客户端', resources: ['local-src', 'git-remote'], permissions: [{ resourceId: 'local-src', action: 'read', required: true }], flow })
  await config.checkWorkflow(draft.id)
  await config.publishWorkflow(draft.id)

  const context = config.localCapabilityContext({ callerNodeId: config.nodeId })
  const serialized = JSON.stringify(context)
  const token = await config.getAccessToken()
  assert.equal(serialized.includes('git-secret-value-DoNotLeak'), false)
  assert.equal(serialized.includes('credentialRef'), false)
  assert.equal(serialized.includes('node-resource-'), false)
  assert.equal(serialized.includes(token), false)
  assert.equal(serialized.includes('addresses'), false)
  assert.equal(secrets.values.has('node-resource-git-remote'), true)
  assert.equal(context.node.name, '构建节点')
  assert.equal(context.node.description, '日常构建与打包')
  assert.equal(context.node.revision, config.state.node.applied.revision)
  assert.equal(context.environment.platform, process.platform)
  assert.equal(context.environment.hostname, hostname())
  assert.ok(context.environment.arch)
  assert.ok(context.environment.release)
  assert.equal(context.selfCheck.completed, true)
  assert.equal(context.selfCheck.canStart, true)
  const localResource = context.resources.find(item => item.id === 'local-src')
  assert.deepEqual(localResource.ceiling, ['read'])
  assert.deepEqual(localResource.provenActions, ['read'])
  assert.equal(localResource.status, 'ok')
  const gitResource = context.resources.find(item => item.id === 'git-remote')
  assert.deepEqual(gitResource.provenActions, ['read'])
  assert.equal(gitResource.status, 'ok')
  assert.equal(context.workflows.length, 1)
  assert.equal(context.workflows[0].id, draft.id)
  assert.equal(context.workflows[0].name, '打包流程')
  assert.equal(context.workflows[0].available, true)
  assert.equal(context.workflows[0].selfChecked, true)
  assert.deepEqual(context.workflows[0].resources, ['源码', '风控仓库'])
  assert.equal(context.workflows[0].flowSummary, '构建')

  const nextView = await config.nodeView()
  await config.saveDesired({ ...nextView.desired, name: '未应用的名称' }, { expectedRevision: nextView.desired.revision })
  const afterDesired = config.localCapabilityContext({ callerNodeId: config.nodeId })
  assert.equal(afterDesired.node.name, '构建节点')
  assert.equal(afterDesired.node.revision, config.state.node.applied.revision)
})

test('节点策略字段默认值、非法值归一与旧配置缺字段归一', async t => {
  const { config, root } = await makeConfig(t)
  const view = await config.nodeView()
  assert.equal(view.desired.workMode, 'resource')
  assert.equal(view.desired.allowForward, true)
  assert.equal(view.desired.allowExecute, true)
  assert.equal(view.desired.schedulingGuidance, 'inferred')
  assert.equal(view.applied.workMode, 'resource')
  assert.equal(view.applied.allowForward, true)
  assert.equal(view.applied.allowExecute, true)
  assert.equal(view.applied.schedulingGuidance, 'inferred')
  const saved = await config.saveDesired({ ...view.desired, workMode: 'bogus', schedulingGuidance: 'nope', allowForward: 'yes', allowExecute: null }, { expectedRevision: view.desired.revision })
  assert.equal(saved.desired.workMode, 'resource')
  assert.equal(saved.desired.schedulingGuidance, 'inferred')
  assert.equal(saved.desired.allowForward, true)
  assert.equal(saved.desired.allowExecute, true)
  const legacyRoot = await mkdtemp(join(tmpdir(), 'mesh-node-legacy-'))
  t.after(() => rm(legacyRoot, { recursive: true, force: true }))
  await writeFile(join(legacyRoot, 'configuration.json'), JSON.stringify({ schemaVersion: 1, node: { desired: { revision: 4, name: '旧节点', host: '127.0.0.1', port: 8657, model: { mode: 'inherit', provider: '', model: '', reasoningEffort: '' }, workspace: { rootDir: join(legacyRoot, 'workspaces'), retentionDays: 7 }, resources: [] }, applied: null }, workflows: { records: {}, checks: {}, nextRevision: 1 } }))
  const legacy = new NodeConfiguration({ rootDir: legacyRoot, nodeId: 'legacy-node' })
  await legacy.init()
  assert.equal(legacy.state.node.desired.workMode, 'resource')
  assert.equal(legacy.state.node.desired.allowForward, true)
  assert.equal(legacy.state.node.desired.allowExecute, true)
  assert.equal(legacy.state.node.desired.schedulingGuidance, 'inferred')
  assert.equal(legacy.state.node.applied.workMode, 'resource')
  assert.equal(legacy.state.node.applied.schedulingGuidance, 'inferred')
  assert.equal(root.length > 0, true)
})

test('策略字段随保存、自检、应用与读取往返，applied 完整复制且不产生新自检项', async t => {
  const { config, root } = await readyNode(t)
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, workMode: 'workflow-strict', schedulingGuidance: 'declared', allowForward: false, allowExecute: true }, { expectedRevision: view.desired.revision })
  assert.equal(saved.desired.workMode, 'workflow-strict')
  assert.equal(saved.desired.allowForward, false)
  const check = await config.checkNode()
  assert.equal(check.canStart, true)
  assert.equal(check.items.some(item => /workMode|allowForward|allowExecute|schedulingGuidance/.test(JSON.stringify(item))), false)
  const applied = await config.apply({ expectedRevision: saved.desired.revision })
  assert.equal(applied.applied.workMode, 'workflow-strict')
  assert.equal(applied.applied.allowForward, false)
  assert.equal(applied.applied.allowExecute, true)
  assert.equal(applied.applied.schedulingGuidance, 'declared')
  assert.equal(config.state.node.applied.schedulingGuidance, 'declared')
  assert.equal((await config.nodeStatus()).state, 'ready')
  const persisted = JSON.parse(await readFile(join(root, 'configuration.json'), 'utf8'))
  assert.equal(persisted.node.desired.workMode, 'workflow-strict')
  assert.equal(persisted.node.applied.workMode, 'workflow-strict')
  assert.equal(persisted.node.applied.allowForward, false)
  assert.equal(persisted.node.applied.schedulingGuidance, 'declared')
  const reloaded = new NodeConfiguration({ rootDir: root, nodeId: 'node-test' })
  await reloaded.init()
  assert.equal(reloaded.state.node.desired.schedulingGuidance, 'declared')
  assert.equal(reloaded.state.node.applied.workMode, 'workflow-strict')
  assert.equal(reloaded.state.node.applied.allowExecute, true)
})

test('工作流 access 归一化、去重与随保存、发布、视图往返且不随自检失效', async t => {
  const { config } = await readyNode(t)
  const nodeA = randomUUID(); const nodeB = randomUUID()
  const saved = await config.saveWorkflow({ name: '名单工作流', description: 'd', resources: [], permissions: [], access: { scope: 'nodes', nodeIds: [nodeA, nodeA, nodeB, 'bad-id', 7, null] } })
  assert.deepEqual(saved.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const resaved = await config.saveWorkflow({ ...saved.draft }, { expectedRevision: saved.draft.revision })
  assert.deepEqual(resaved.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const kept = await config.saveWorkflow({ id: saved.id, name: '名单工作流', description: 'd', expectedRevision: resaved.draft.revision })
  assert.deepEqual(kept.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const cleared = await config.saveWorkflow({ id: saved.id, name: '名单工作流', description: 'd', access: null, expectedRevision: kept.draft.revision })
  assert.deepEqual(cleared.draft.access, { scope: 'owner', nodeIds: [] })
  const restored = await config.saveWorkflow({ id: saved.id, name: '名单工作流', description: 'd', access: { scope: 'nodes', nodeIds: [nodeA, nodeB] }, expectedRevision: cleared.draft.revision })
  assert.deepEqual(restored.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const ownerWithIds = await config.saveWorkflow({ name: '属主工作流', description: 'd', access: { scope: 'owner', nodeIds: [nodeA] } })
  assert.deepEqual(ownerWithIds.draft.access, { scope: 'owner', nodeIds: [] })
  const badScope = await config.saveWorkflow({ name: '非法范围', description: 'd', access: { scope: 'everyone', nodeIds: [nodeA] } })
  assert.deepEqual(badScope.draft.access, { scope: 'owner', nodeIds: [] })
  const plain = await config.saveWorkflow({ name: '默认范围', description: 'd' })
  assert.deepEqual(plain.draft.access, { scope: 'owner', nodeIds: [] })
  await config.checkWorkflow(saved.id)
  const published = await config.publishWorkflow(saved.id)
  assert.deepEqual(published.published.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const shown = (await config.workflowsView()).workflows.find(item => item.id === saved.id)
  assert.deepEqual(shown.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  assert.deepEqual(shown.published.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  const nextView = await config.nodeView()
  const changed = await config.saveDesired({ ...nextView.desired, name: '节点改名' }, { expectedRevision: nextView.desired.revision })
  await config.checkNode()
  await config.apply({ expectedRevision: changed.desired.revision })
  const afterNodeChange = (await config.workflowsView()).workflows.find(item => item.id === saved.id)
  assert.deepEqual(afterNodeChange.draft.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  assert.deepEqual(afterNodeChange.published.access, { scope: 'nodes', nodeIds: [nodeA, nodeB] })
  assert.equal(afterNodeChange.availability.selfChecked, false)
})

test('未归档已发布工作流名称唯一：草稿可重名，发布冲突 409，归档释放，重发同名不冲突', async t => {
  const { config } = await readyNode(t)
  const first = await config.saveWorkflow({ name: '共享名称', description: '甲' })
  await config.publishWorkflow(first.id)
  const second = await config.saveWorkflow({ name: '共享名称', description: '乙' })
  assert.equal(second.draft.name, '共享名称')
  await assert.rejects(() => config.publishWorkflow(second.id), error => {
    assert.equal(error.code, 'WORKFLOW_NAME_CONFLICT')
    assert.equal(error.status, 409)
    return true
  })
  const republished = await config.publishWorkflow(first.id)
  assert.equal(republished.published.name, '共享名称')
  const trimmed = await config.saveWorkflow({ name: '共享名称 ', description: '丙' })
  assert.equal(trimmed.draft.name, '共享名称')
  await assert.rejects(() => config.publishWorkflow(trimmed.id), error => error.code === 'WORKFLOW_NAME_CONFLICT')
  const caseVariant = await config.saveWorkflow({ name: '共享名称a', description: '丁' })
  const casePublished = await config.publishWorkflow(caseVariant.id)
  assert.equal(casePublished.published.name, '共享名称a')
  await config.archiveWorkflow(first.id)
  const released = await config.publishWorkflow(second.id)
  assert.equal(released.published.name, '共享名称')
})

test('未知字段与凭据样式值不会写入节点配置或工作流定义', async t => {
  const { config, root } = await makeConfig(t)
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, unknownCredential: { token: 'glpat-should-not-persist' }, accessToken: 'tok-should-not-persist' }, { expectedRevision: view.desired.revision })
  assert.equal(saved.desired.unknownCredential, undefined)
  assert.equal(saved.desired.accessToken, undefined)
  const persistedNode = await readFile(join(root, 'configuration.json'), 'utf8')
  assert.equal(persistedNode.includes('glpat-should-not-persist'), false)
  assert.equal(persistedNode.includes('tok-should-not-persist'), false)
  const nodeId = randomUUID()
  const workflow = await config.saveWorkflow({ name: '凭据检查', description: 'd', secretField: 'workflow-secret', access: { scope: 'nodes', nodeIds: [nodeId], credential: 'access-secret', token: 'tok' } })
  assert.equal(workflow.draft.secretField, undefined)
  assert.deepEqual(workflow.draft.access, { scope: 'nodes', nodeIds: [nodeId] })
  assert.deepEqual(Object.keys(workflow.draft.access).sort(), ['nodeIds', 'scope'])
  const persistedWorkflow = await readFile(join(root, 'configuration.json'), 'utf8')
  assert.equal(persistedWorkflow.includes('workflow-secret'), false)
  assert.equal(persistedWorkflow.includes('access-secret'), false)
})

test('未自检与模型未通过自检都能生成草稿，生成器真实失败原样抛出', async t => {
  let calls = 0
  const composed = await makeConfig(t, { extra: { workflowComposer: async () => { calls++; return { name: '生成草稿', description: '读取源码', resources: [], permissions: [] } } } })
  assert.equal(composed.config.selfCheckCompleted(), false)
  const result = await composed.config.composeWorkflow('读取源码')
  assert.equal(result.draft.name, '生成草稿')
  assert.equal(calls, 1)
  const failing = await makeConfig(t, { probe: () => false, extra: { workflowComposer: async () => { throw new Error('模型调用失败：rate limited') } } })
  await assert.rejects(() => failing.config.composeWorkflow('读取源码'), error => /模型调用失败：rate limited/.test(error.message))
  const noComposer = await makeConfig(t)
  await assert.rejects(() => noComposer.config.composeWorkflow('读取源码'), error => error.code === 'WORKFLOW_COMPOSER_UNAVAILABLE')
});

test('自检可针对候选配置：不写 desired，内容与当前编辑一致才算检查', async t => {
  const { config } = await makeConfig(t)
  const view = await config.nodeView()
  const candidate = { ...view.desired, name: '候选内容' }
  const check = await config.checkNode({ config: candidate })
  assert.equal(check.ok, true)
  assert.ok(check.contentHash)
  assert.equal(config.state.node.desired.name, view.desired.name)
  assert.equal(config.state.node.desired.revision, view.desired.revision)
  assert.equal(config.state.node.desired.revision, 0)
  const after = await config.nodeView()
  assert.equal(after.check, null, '候选内容与 desired 不一致时不显示为当前配置的自检')
  await config.checkNode()
  const checked = await config.nodeView()
  assert.ok(checked.check)
  assert.equal(checked.check.ok, true)
})
test('检查新鲜度按内容判断：确认生效后同一内容仍显示已自检', async t => {
  const { config } = await makeConfig(t)
  const view = await config.nodeView()
  const candidate = { ...view.desired, name: '内容一致' }
  const check = await config.checkNode({ config: candidate })
  assert.equal(check.ok, true)
  const confirmed = await config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision })
  assert.equal(confirmed.desired.name, '内容一致')
  assert.equal(confirmed.applied.name, '内容一致')
  assert.ok(confirmed.check, '确认后相同内容仍显示已自检')
  assert.equal(confirmed.check.ok, true)
  assert.equal(confirmed.appliedCheck?.ok, true)
  assert.equal(config.selfCheckCompleted(), true)
  const drifted = await config.confirmConfig({ config: { ...candidate, description: '再改一点' }, expectedRevision: confirmed.desired.revision })
  assert.equal(drifted.check, null, '内容变了就没有对应自检')
})
test('确认一步生效：冲突与结构错误不改 desired，应用失败保留 desired 可重试', async t => {
  const { config } = await makeConfig(t)
  const view = await config.nodeView()
  await assert.rejects(() => config.confirmConfig({ config: { ...view.desired, name: '冲突' }, expectedRevision: view.desired.revision + 5 }), error => {
    assert.match(error.message, /重新载入/)
    return error.code === 'CONFIG_CONFLICT'
  })
  assert.equal(config.state.node.desired.revision, view.desired.revision)
  assert.equal(config.state.node.desired.name, view.desired.name)
  await assert.rejects(() => config.confirmConfig({ config: { ...view.desired, port: 70000 }, expectedRevision: view.desired.revision }), error => error.code === 'CONFIG_INVALID')
  assert.equal(config.state.node.desired.revision, view.desired.revision)
  assert.equal(config.state.node.desired.port, view.desired.port)
  const originalName = config.state.node.applied.name
  config.onApplied = async () => { throw new Error('bind failed') }
  await assert.rejects(() => config.confirmConfig({ config: { ...view.desired, name: '刚确认' }, expectedRevision: view.desired.revision }), error => error.code === 'NODE_APPLY_FAILED')
  assert.equal(config.state.node.applied.name, originalName, '应用失败回滚 applied')
  assert.equal(config.state.node.desired.name, '刚确认', '刚确认的 desired 保留用于重试')
  assert.equal(config.state.node.desired.revision, view.desired.revision + 1)
  config.onApplied = null
  const retried = await config.confirmConfig({ config: config.state.node.desired, expectedRevision: config.state.node.desired.revision })
  assert.equal(retried.applied.name, '刚确认')
  assert.equal(retried.status.state, 'unchecked')
})
test('确认不要求先自检：未自检直接确认也生效，状态只是未自检', async t => {
  const { config } = await makeConfig(t)
  const view = await config.nodeView()
  const confirmed = await config.confirmConfig({ config: { ...view.desired, name: '未自检也生效' }, expectedRevision: view.desired.revision })
  assert.equal(confirmed.applied.name, '未自检也生效')
  assert.equal(confirmed.check, null)
  assert.equal(confirmed.status.state, 'unchecked')
  assert.equal(confirmed.status.canStart, true)
  assert.equal(config.selfCheckCompleted(), false)
})
test('候选自检仍要求写入验证授权，且不落盘候选资源', async t => {
  const { config, root } = await makeConfig(t)
  const repo = join(root, 'repo'); await mkdir(repo, { recursive: true })
  const view = await config.nodeView()
  const candidate = { ...view.desired, resources: [{ id: 'writable', name: '可写目录', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'edit_workspace', scope: {} }] }] }
  await assert.rejects(() => config.checkNode({ config: candidate }), error => error.code === 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
  assert.equal(config.state.node.desired.resources.length, 0)
  const check = await config.checkNode({ config: candidate, confirmWriteActions: true })
  assert.equal(check.ok, true)
  assert.ok(check.resources.writable)
  assert.equal(config.state.node.desired.resources.length, 0)
})
test('旧无 config 自检继续检查 desired，按内容索引不破坏修订级资源检查', async t => {
  const fixture = await readyNode(t)
  const { config, repo } = fixture
  assert.ok(config.checkState(config.state.node.applied.revision))
  const resourceCheck = config.resourceCheck(config.state.node.applied.revision, 'source')
  assert.equal(resourceCheck?.status, 'ok')
  const single = await config.checkResource('source')
  assert.equal(single.status, 'ok')
  assert.equal(config.resourceCheck(config.state.node.applied.revision, 'source')?.status, 'ok')
  assert.ok(config.contentCheck(config.state.node.desired), 'desired 内容仍可命中自检')
  assert.ok(repo.length > 0)
})

test('候选自检不得污染生效与期望配置的修订级检查', async t => {
  const fixture = await readyNode(t, { probe: model => model.model === 'default-model' })
  const { config } = fixture
  const appliedRevision = config.state.node.applied.revision
  assert.equal(config.checkState(appliedRevision).ok, true)
  assert.equal(config.selfCheckCompleted(), true)
  assert.equal(config.nodeStatus().state, 'ready')
  const contextBefore = config.currentContext()
  const desiredCheckedAt = (await config.nodeView()).check?.checkedAt
  assert.ok(desiredCheckedAt, 'desired 内容已有权威自检')
  const workflow = await config.saveWorkflow({ name: '读代码', description: '检查源码', resources: ['source'], permissions: [{ resourceId: 'source', action: 'read', required: true }] })
  await config.checkWorkflow(workflow.id)
  await config.publishWorkflow(workflow.id)
  assert.equal(config.workflowAvailability(config.state.workflows.records[workflow.id]).selfChecked, true)
  const view = await config.nodeView()
  const failed = await config.checkNode({ config: { ...view.desired, model: { mode: 'fixed', provider: 'fixed', model: 'bad-model', reasoningEffort: '' } } })
  assert.equal(failed.ok, false)
  assert.equal(config.checkState(appliedRevision).ok, true, '生效配置的修订级自检不被候选覆盖')
  assert.equal(config.selfCheckCompleted(), true)
  assert.equal(config.nodeStatus().state, 'ready')
  assert.equal(config.currentContext(), contextBefore, '工作流上下文哈希不受候选自检影响')
  assert.equal(config.workflowAvailability(config.state.workflows.records[workflow.id]).selfChecked, true)
  const after = await config.nodeView()
  assert.equal(after.appliedCheck?.ok, true)
  assert.equal(after.check?.checkedAt, desiredCheckedAt, 'desired 内容命中的仍是原权威检查，不是候选结果')
  assert.equal(after.check?.ok, true)
})
test('候选自检成功只按内容记录，不改 applied/desired 与其修订级检查', async t => {
  const fixture = await readyNode(t)
  const { config } = fixture
  const desiredRevision = config.state.node.desired.revision
  const before = config.checkState(desiredRevision)
  const view = await config.nodeView()
  const passed = await config.checkNode({ config: { ...view.desired, name: '候选改名' } })
  assert.equal(passed.ok, true)
  assert.equal(config.state.node.desired.name, view.desired.name)
  assert.equal(config.state.node.applied.name, view.desired.name)
  const after = config.checkState(desiredRevision)
  assert.equal(after.checkedAt, before.checkedAt, 'desired 修订仍保留原权威检查')
  assert.equal(after.resources?.source?.status, 'ok')
  const afterView = await config.nodeView()
  assert.equal(afterView.check?.checkedAt, before.checkedAt, 'desired 内容命中原权威检查而非候选')
  assert.equal(afterView.appliedCheck?.ok, true)
})
test('候选内容与 desired 一致时自检记录为该修订的权威检查', async t => {
  const { config } = await makeConfig(t)
  const view = await config.nodeView()
  const same = await config.checkNode({ config: view.desired })
  assert.equal(same.ok, true)
  assert.equal(config.checkState(config.state.node.desired.revision)?.ok, true, '一致内容按权威检查写入修订')
  const after = await config.nodeView()
  assert.equal(after.check?.ok, true, '一致内容显示为当前配置已自检')
})

test('确认生效一步保存凭据：立即生效且视图与落盘无痕', async t => {
  const commands = []
  const { config, root, secrets } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => { commands.push({ cmd, args, env: opts?.env || {} }); return { ok: true, stdout: 'refs', stderr: '' } } } })
  const repo = join(root, 'repo'); await mkdir(repo, { recursive: true })
  const view = await config.nodeView()
  const candidate = { ...view.desired, resources: [
    { id: 'plain', name: '本机目录', kind: 'local', locator: repo, auth: { method: 'none', username: '残留用户名' }, ceiling: [{ action: 'read', scope: {} }] },
    { id: 'git-priv', name: '私有仓库', kind: 'git', locator: 'https://example.com/priv.git', auth: { method: 'basic', username: 'alice' }, ceiling: [{ action: 'read', scope: {} }] },
  ] }
  const confirmed = await config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { 'git-priv': '  pw-for-alice-9137  ' } })
  assert.equal(confirmed.applied.resources.find(r => r.id === 'git-priv').auth.username, 'alice')
  assert.equal(confirmed.applied.resources.find(r => r.id === 'plain').auth.username, '', '无需登录资源清空用户名')
  assert.equal(secrets.values.get('node-resource-git-priv'), 'pw-for-alice-9137')
  assert.deepEqual(confirmed.resourceSecrets['git-priv'], { configured: true, revision: 1 })
  assert.deepEqual(confirmed.resourceSecrets.plain, { configured: false, revision: 0 })
  const viewText = JSON.stringify(confirmed)
  assert.equal(viewText.includes('pw-for-alice-9137'), false, '返回视图不含凭据值')
  assert.equal(viewText.includes('credentialRef'), false, '返回视图不含 credentialRef')
  assert.equal((await readFile(join(root, 'configuration.json'), 'utf8')).includes('pw-for-alice-9137'), false, 'configuration.json 不含凭据值')
  const checked = await config.checkResource('git-priv')
  assert.equal(checked.status, 'ok')
  const lsRemote = commands.find(call => call.args[0] === 'ls-remote')
  assert.equal(lsRemote.env.GIT_CONFIG_KEY_0, 'http.extraHeader')
  assert.equal(lsRemote.env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('alice:pw-for-alice-9137').toString('base64')}`)
  assert.equal(JSON.stringify(await config.nodeView()).includes('pw-for-alice-9137'), false)
})

test('凭据事务：缺凭据被拒且零变更，换方式、切 none 与删资源都不留旧凭据', async t => {
  const { config, secrets } = await makeConfig(t)
  const view = await config.nodeView()
  const gitRes = auth => ({ id: 'git-a', name: '仓库甲', kind: 'git', locator: 'https://example.com/a.git', auth, ceiling: [{ action: 'read', scope: {} }] })
  const first = await config.confirmConfig({ config: { ...view.desired, resources: [gitRes({ method: 'token', username: 'bot' })] }, expectedRevision: view.desired.revision, resourceSecrets: { 'git-a': 'old-secret-1' } })
  assert.equal(first.applied.resources[0].auth.username, '', '令牌方式不保留用户名')
  assert.equal(first.resourceSecrets['git-a'].revision, 1)
  const statesBefore = JSON.stringify({ desired: config.state.node.desired, applied: config.state.node.applied, secretRevisions: config.state.node.secretRevisions })
  await assert.rejects(() => config.confirmConfig({ config: { ...config.state.node.desired, resources: [...config.state.node.desired.resources, { id: 'git-b', name: '仓库乙', kind: 'git', locator: 'https://example.com/b.git', auth: { method: 'basic', username: 'u' }, ceiling: [] }] }, expectedRevision: first.desired.revision }), error => {
    assert.equal(error.code, 'SECRET_REQUIRED')
    assert.equal(error.status, 400)
    assert.match(error.message, /仓库乙/)
    return true
  })
  await assert.rejects(() => config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'basic', username: 'bot' })] }, expectedRevision: first.desired.revision }), error => error.code === 'SECRET_REQUIRED')
  assert.equal(JSON.stringify({ desired: config.state.node.desired, applied: config.state.node.applied, secretRevisions: config.state.node.secretRevisions }), statesBefore, '被拒绝的确认不产生任何状态与凭据变化')
  assert.equal(secrets.values.get('node-resource-git-a'), 'old-secret-1', '旧凭据原样保留')
  assert.equal(secrets.values.has('node-resource-git-b'), false)
  const switched = await config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'basic', username: 'bot' })] }, expectedRevision: first.desired.revision, resourceSecrets: { 'git-a': 'new-secret-2' } })
  assert.equal(secrets.values.get('node-resource-git-a'), 'new-secret-2')
  assert.equal([...secrets.values.values()].includes('old-secret-1'), false, '旧凭据值不再存在')
  assert.equal(switched.resourceSecrets['git-a'].revision, 2)
  assert.equal(switched.applied.resources[0].auth.username, 'bot')
  const toNone = await config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'none', username: 'bot' })] }, expectedRevision: switched.desired.revision })
  assert.equal(secrets.values.has('node-resource-git-a'), false, '切到 none 删除旧凭据')
  assert.equal(toNone.desired.resources[0].auth.username, '', '切到 none 清空用户名')
  assert.equal(toNone.resourceSecrets['git-a'].configured, false)
  assert.equal(toNone.resourceSecrets['git-a'].revision, 3)
  await assert.rejects(() => config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'token' })] }, expectedRevision: toNone.desired.revision }), error => error.code === 'SECRET_REQUIRED', '切回不复活旧凭据')
  const restored = await config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'token' })] }, expectedRevision: toNone.desired.revision, resourceSecrets: { 'git-a': 'secret-3' } })
  assert.equal(restored.resourceSecrets['git-a'].revision, 4)
  const removed = await config.confirmConfig({ config: { ...config.state.node.desired, resources: [] }, expectedRevision: restored.desired.revision })
  assert.equal(secrets.values.has('node-resource-git-a'), false, '删除资源同时删除凭据')
  assert.equal(removed.resourceSecrets['git-a'], undefined)
  await assert.rejects(() => config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'token' })] }, expectedRevision: removed.desired.revision }), error => error.code === 'SECRET_REQUIRED')
  const readded = await config.confirmConfig({ config: { ...config.state.node.desired, resources: [gitRes({ method: 'token' })] }, expectedRevision: removed.desired.revision, resourceSecrets: { 'git-a': 'secret-4' } })
  assert.equal(readded.resourceSecrets['git-a'].configured, true)
  assert.equal(readded.resourceSecrets['git-a'].revision, 6)
})

test('自检新鲜度跟随凭据：新增或更换凭据后旧检查不复用，凭据不变同内容仍复用', async t => {
  const { config } = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: true, stdout: 'refs', stderr: '' }) } })
  const view = await config.nodeView()
  const resources = [{ id: 'git-c', name: '仓库丙', kind: 'git', locator: 'https://example.com/c.git', auth: { method: 'token' }, ceiling: [{ action: 'read', scope: {} }] }]
  const saved = await config.saveDesired({ ...view.desired, resources }, { expectedRevision: view.desired.revision })
  const blocked = await config.checkNode()
  assert.equal(blocked.resources['git-c'].status, 'blocked')
  assert.equal(blocked.resources['git-c'].secretRevision, 0)
  const confirmed = await config.confirmConfig({ config: config.state.node.desired, expectedRevision: saved.desired.revision, resourceSecrets: { 'git-c': 'check-secret-1' } })
  assert.equal(confirmed.check, null, '新增凭据后不能复用缺凭据时的检查')
  const checked = await config.checkNode()
  assert.equal(checked.resources['git-c'].status, 'ok')
  assert.equal(checked.resources['git-c'].secretRevision, 1)
  const checkedView = await config.nodeView()
  assert.ok(checkedView.check)
  const reused = await config.confirmConfig({ config: config.state.node.desired, expectedRevision: confirmed.desired.revision })
  assert.ok(reused.check, '同内容且凭据未变时确认仍复用自检')
  assert.equal(reused.check.checkedAt, checkedView.check.checkedAt)
  assert.equal(reused.appliedCheck?.ok, true)
  assert.ok(config.selfCheckCompleted())
  const rotated = await config.confirmConfig({ config: config.state.node.desired, expectedRevision: reused.desired.revision, resourceSecrets: { 'git-c': 'check-secret-2' } })
  assert.equal(rotated.check, null, '更换凭据后旧检查不复用')
  assert.equal(rotated.appliedCheck, null)
  assert.equal((await config.nodeView()).check, null)
  assert.equal(config.selfCheckCompleted(), false)
})

test('凭据入参校验：未知资源、向无需登录资源传凭据与非文本凭据都被拒且无部分写入，空字符串不更新', async t => {
  const { config, root, secrets } = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: true, stdout: '', stderr: '' }) } })
  const repo = join(root, 'repo'); await mkdir(repo, { recursive: true })
  const view = await config.nodeView()
  const candidate = { ...view.desired, resources: [
    { id: 'open', name: '无需登录资源', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] },
    { id: 'need', name: '要凭据资源', kind: 'git', locator: 'https://example.com/d.git', auth: { method: 'token' }, ceiling: [{ action: 'read', scope: {} }] },
  ] }
  const statesBefore = JSON.stringify({ desired: config.state.node.desired, secretRevisions: config.state.node.secretRevisions })
  await assert.rejects(() => config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { ghost: 'x-1', need: 'good-secret-keep' } }), error => {
    assert.equal(error.code, 'RESOURCE_SECRETS_INVALID')
    assert.equal(error.message.includes('good-secret-keep'), false)
    return true
  })
  await assert.rejects(() => config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { open: 'forbidden-secret-keep' } }), error => {
    assert.equal(error.code, 'RESOURCE_SECRETS_INVALID')
    assert.equal(error.message.includes('forbidden-secret-keep'), false)
    return true
  })
  await assert.rejects(() => config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { need: { token: 'object-secret-keep' } } }), error => {
    assert.equal(error.code, 'RESOURCE_SECRETS_INVALID')
    assert.equal(error.message.includes('object-secret-keep'), false)
    return true
  })
  await assert.rejects(() => config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: ['array-secret-keep'] }), error => error.code === 'RESOURCE_SECRETS_INVALID')
  assert.equal(JSON.stringify({ desired: config.state.node.desired, secretRevisions: config.state.node.secretRevisions }), statesBefore, '非法入参不产生任何变更')
  assert.equal(secrets.values.has('node-resource-need'), false, '同一事务里的合法凭据也不得先写入')
  assert.equal((await readFile(join(root, 'configuration.json'), 'utf8')).includes('good-secret-keep'), false)
  const first = await config.confirmConfig({ config: candidate, expectedRevision: view.desired.revision, resourceSecrets: { need: 'keep-secret' } })
  assert.equal(secrets.values.get('node-resource-need'), 'keep-secret')
  const blank = await config.confirmConfig({ config: config.state.node.desired, expectedRevision: first.desired.revision, resourceSecrets: { need: '   ' } })
  assert.equal(blank.resourceSecrets.need.revision, first.resourceSecrets.need.revision, '空凭据不更新也不自增修订')
  assert.equal(secrets.values.get('node-resource-need'), 'keep-secret')
})
