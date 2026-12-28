import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeConfiguration } from '../lib/node-configuration.mjs'
import { NodeService } from '../lib/node-service.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}
const catalog = { defaultSelection: { provider: 'default-provider', model: 'default-model' }, models: [{ provider: 'default-provider', id: 'default-model', name: 'Default' }] }
async function readyNode(t) {
  const root = await mkdtemp(join(tmpdir(), 'mesh-binding-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = join(root, 'repo'); await mkdir(repo, { recursive: true })
  const config = new NodeConfiguration({ rootDir: root, nodeId: 'node-test', secretStore: memorySecrets(), modelCatalog: async () => catalog, modelProbe: async () => ({ ok: true, message: 'test' }) })
  await config.init()
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, resources: [{ id: 'source', name: '源码', kind: 'local', locator: repo, auth: { method: 'none' }, ceiling: [{ action: 'read', scope: {} }] }] }, { expectedRevision: view.desired.revision })
  const check = await config.checkNode()
  assert.equal(check.canStart, true)
  await config.apply({ expectedRevision: saved.desired.revision })
  return { root, config, repo }
}
async function publishWorkflow(config, input) {
  const saved = await config.saveWorkflow({ description: '测试工作流', resources: [], permissions: [], ...input })
  return config.publishWorkflow(saved.id)
}

test('appliedPolicy 读取当前生效的节点策略', async t => {
  const { config } = await readyNode(t)
  assert.deepEqual(config.appliedPolicy(), { workMode: 'resource', allowForward: true, allowExecute: true, schedulingGuidance: 'inferred' })
  const view = await config.nodeView()
  const saved = await config.saveDesired({ ...view.desired, workMode: 'workflow-auto', allowForward: false, allowExecute: false, schedulingGuidance: 'declared' }, { expectedRevision: view.desired.revision })
  await config.checkNode()
  await config.apply({ expectedRevision: saved.desired.revision })
  assert.deepEqual(config.appliedPolicy(), { workMode: 'workflow-auto', allowForward: false, allowExecute: false, schedulingGuidance: 'declared' })
})

test('planWorkflowForCaller 按名称冻结本地已发布工作流的资源、flow 与修订', async t => {
  const { config, repo } = await readyNode(t)
  const flow = { name: '根', task: '生成', outcomes: [] }
  const published = await publishWorkflow(config, { name: '报告流程', description: '生成报告', resources: ['source'], flow, access: { scope: 'public' } })
  const plan = config.planWorkflowForCaller({ callerNodeId: randomUUID(), workflowName: '报告流程', explicit: true })
  assert.equal(plan.ok, true)
  assert.equal(plan.plan.workflowId, published.id)
  assert.equal(plan.plan.workflowName, '报告流程')
  assert.equal(plan.plan.revision, published.published.revision)
  assert.deepEqual(plan.plan.resources, [{ id: 'source', name: '源码', kind: 'local', locator: repo }])
  assert.equal(plan.plan.resourcesComplete, true)
  assert.deepEqual(plan.plan.flow, flow)
  const missing = config.planWorkflowForCaller({ callerNodeId: randomUUID(), workflowName: '不存在流程' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'WORKFLOW_NOT_FOUND')
  config.state.workflows.records['duplicate-record'] = {
    id: 'duplicate-record', createdAt: published.createdAt, updatedAt: published.updatedAt, archived: false, draft: null,
    published: { name: '报告流程', description: '另一个', revision: 1, resources: [], permissions: [], access: { scope: 'public', nodeIds: [] } },
  }
  const ambiguous = config.planWorkflowForCaller({ callerNodeId: randomUUID(), workflowName: '报告流程', explicit: true })
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.code, 'WORKFLOW_NAME_AMBIGUOUS')
})

test('四种访问范围与显式/自动差异：候选与计划都按调用方过滤', async t => {
  const { config } = await readyNode(t)
  const peer = randomUUID()
  const listed = randomUUID()
  const pub = await publishWorkflow(config, { name: '公开流程', description: 'd', access: { scope: 'public' } })
  const own = await publishWorkflow(config, { name: '归属流程', description: 'd', access: { scope: 'owner' } })
  const exp = await publishWorkflow(config, { name: '显式流程', description: 'd', access: { scope: 'explicit' } })
  const nodes = await publishWorkflow(config, { name: '名单流程', description: 'd', access: { scope: 'nodes', nodeIds: [listed] } })
  assert.equal(config.planWorkflowForCaller({ callerNodeId: peer, workflowName: '公开流程', explicit: false }).ok, true)
  assert.equal(config.planWorkflowForCaller({ callerNodeId: peer, workflowName: '归属流程', explicit: false }).code, 'WORKFLOW_ACCESS_DENIED')
  assert.equal(config.planWorkflowForCaller({ callerNodeId: config.nodeId, workflowName: '归属流程', explicit: false }).ok, true)
  assert.equal(config.planWorkflowForCaller({ callerNodeId: peer, workflowName: '显式流程', explicit: false }).code, 'WORKFLOW_ACCESS_DENIED')
  assert.equal(config.planWorkflowForCaller({ callerNodeId: peer, workflowName: '显式流程', explicit: true }).ok, true)
  assert.equal(config.planWorkflowForCaller({ callerNodeId: listed, workflowName: '名单流程', explicit: false }).ok, true)
  assert.equal(config.planWorkflowForCaller({ callerNodeId: peer, workflowName: '名单流程', explicit: false }).code, 'WORKFLOW_ACCESS_DENIED')
  const peerCandidates = config.autoInferenceCandidates({ callerNodeId: peer }).map(item => item.id)
  assert.ok(peerCandidates.includes(pub.id))
  assert.equal(peerCandidates.includes(own.id), false)
  assert.equal(peerCandidates.includes(exp.id), false, 'explicit 范围永不进入自动推断候选')
  assert.equal(peerCandidates.includes(nodes.id), false)
  const ownerCandidates = config.autoInferenceCandidates({ callerNodeId: config.nodeId }).map(item => item.id)
  assert.ok(ownerCandidates.includes(own.id))
  assert.equal(ownerCandidates.includes(exp.id), false)
})

test('localCapabilityContext 无调用方时 fail-closed 仅公开，按调用方过滤，autoOnly 排除 explicit-only', async t => {
  const { config } = await readyNode(t)
  const peer = randomUUID()
  const pub = await publishWorkflow(config, { name: '公开流程', description: 'd', access: { scope: 'public' } })
  const own = await publishWorkflow(config, { name: '归属流程', description: 'd', access: { scope: 'owner' } })
  const exp = await publishWorkflow(config, { name: '显式流程', description: 'd', access: { scope: 'explicit' } })
  const anonymous = config.localCapabilityContext()
  assert.equal(anonymous.workflows.some(item => item.id === exp.id), false, '无调用方上下文不得泄露 explicit-only')
  assert.equal(anonymous.workflows.some(item => item.id === own.id), false, '无调用方上下文仅保留公开范围')
  assert.ok(anonymous.workflows.some(item => item.id === pub.id))
  const withCaller = config.localCapabilityContext({ callerNodeId: peer })
  assert.ok(withCaller.workflows.some(item => item.id === exp.id), '非 autoOnly 时显式范围工作流对任何调用方可见')
  assert.ok(withCaller.workflows.some(item => item.id === pub.id))
  const auto = config.localCapabilityContext({ callerNodeId: peer, autoOnly: true })
  assert.equal(auto.workflows.some(item => item.id === exp.id), false, 'autoOnly 摘要必须排除 explicit-only')
  assert.ok(auto.workflows.some(item => item.id === pub.id))
})

test('revalidateWorkflowPlan 拒绝归档、改名、同名复用、范围收紧与资源缺失，允许修订更新', async t => {
  const { config } = await readyNode(t)
  const caller = randomUUID()
  const first = await publishWorkflow(config, { name: '报告流程', description: 'd', resources: ['source'], access: { scope: 'public' } })
  const plan = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '报告流程', explicit: true })
  assert.equal(config.revalidateWorkflowPlan(plan.plan).ok, true)
  await config.archiveWorkflow(first.id)
  assert.equal(config.revalidateWorkflowPlan(plan.plan).code, 'WORKFLOW_BINDING_ARCHIVED')

  const second = await publishWorkflow(config, { name: '改名流程', description: 'd', resources: ['source'], access: { scope: 'public' } })
  const plan2 = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '改名流程', explicit: true })
  await config.saveWorkflow({ id: second.id, name: '又改名', description: 'd', resources: ['source'], access: { scope: 'public' } }, { expectedRevision: second.draft.revision })
  await config.publishWorkflow(second.id)
  assert.equal(config.revalidateWorkflowPlan(plan2.plan).code, 'WORKFLOW_BINDING_RENAMED')
  const plan2b = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '又改名', explicit: true })
  config.state.workflows.records['reuse-record'] = {
    id: 'reuse-record', createdAt: plan2b.plan.workflowId, updatedAt: plan2b.plan.workflowId, archived: false, draft: null,
    published: { name: '又改名', description: 'd2', revision: 1, resources: [], permissions: [], access: { scope: 'public', nodeIds: [] } },
  }
  assert.equal(config.revalidateWorkflowPlan(plan2b.plan).code, 'WORKFLOW_BINDING_NAME_REUSED')

  const third = await publishWorkflow(config, { name: '收紧流程', description: 'd', access: { scope: 'public' } })
  const plan3 = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '收紧流程', explicit: true })
  await config.saveWorkflow({ id: third.id, name: '收紧流程', description: 'd', access: { scope: 'nodes', nodeIds: [randomUUID()] } }, { expectedRevision: third.draft.revision })
  await config.publishWorkflow(third.id)
  assert.equal(config.revalidateWorkflowPlan(plan3.plan).code, 'WORKFLOW_BINDING_ACCESS_DENIED')

  const fourth = await publishWorkflow(config, { name: '资源流程', description: 'd', resources: ['source'], access: { scope: 'public' } })
  const plan4 = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '资源流程', explicit: true })
  config.state.node.applied.resources = config.state.node.applied.resources.filter(item => item.id !== 'source')
  assert.equal(config.revalidateWorkflowPlan(plan4.plan).code, 'WORKFLOW_BINDING_RESOURCES_INCOMPLETE')

  const fifth = await publishWorkflow(config, { name: '修订流程', description: 'd', access: { scope: 'public' } })
  const plan5 = config.planWorkflowForCaller({ callerNodeId: caller, workflowName: '修订流程', explicit: true })
  await config.saveWorkflow({ id: fifth.id, name: '修订流程', description: 'd 更新', access: { scope: 'public' } }, { expectedRevision: fifth.draft.revision })
  await config.publishWorkflow(fifth.id)
  const refreshed = config.revalidateWorkflowPlan(plan5.plan)
  assert.equal(refreshed.ok, true, '同一编号的修订更新允许，执行使用接取时冻结的版本')
  config.state.workflows.records[fifth.id].published.revision = 0
  assert.equal(config.revalidateWorkflowPlan(plan5.plan).code, 'WORKFLOW_BINDING_REVISION')
})

test('admit 遗留路径记录绑定；创建后归档、改名、收紧范围在执行前被拒绝且不改道', async t => {
  const { config } = await readyNode(t)
  const svcRoot = await mkdtemp(join(tmpdir(), 'mesh-binding-svc-'))
  t.after(() => rm(svcRoot, { recursive: true, force: true }))
  const svc = new NodeService({ rootDir: join(svcRoot, 'node'), defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, selectionMs: 30, taskDeadlineMs: 1500 }, logger: { info() {}, warn() {} }, secretStore: memorySecrets() })
  await svc.init()
  svc.workflowGate = input => config.admit(input)
  svc.bindingValidator = plan => config.revalidateWorkflowPlan(plan)
  svc.policyProvider = () => config.appliedPolicy()
  svc.selfCheckProvider = () => config.selfCheckCompleted()
  svc.workRunner = async () => { throw new Error('绑定失效后不得执行') }
  const realRun = svc.runLocalTask.bind(svc)
  const runCase = async (workflowName, mutate) => {
    const published = await publishWorkflow(config, { name: workflowName, description: 'd', resources: ['source'], access: { scope: 'public' } })
    let releaseGate
    const gatePromise = new Promise(resolve => { releaseGate = resolve })
    svc.runLocalTask = async taskId => { await gatePromise; return realRun(taskId) }
    const created = await svc.createTask({ title: '遗留编号', description: '创建后变更绑定', workflowId: published.id })
    await mutate(published.id)
    releaseGate()
    const task = await svc.waitForTask(created.taskId, { timeoutMs: 5000 })
    svc.runLocalTask = realRun
    return task
  }

  const archived = await runCase('归档流程', id => config.archiveWorkflow(id))
  assert.equal(archived.status, 'failed')
  assert.equal(archived.error.code, 'WORKFLOW_BINDING_INVALID')
  assert.equal(archived.mode, 'local', '绑定失效不得改道网络')
  assert.equal(archived.selectedWorkflow.workflowName, '归档流程')
  assert.equal(archived.selectedWorkflow.selectedBy, 'task')
  assert.equal(archived.selectedWorkflow.nodeId, svc.nodeId)

  const renamed = await runCase('改名流程', async id => {
    const record = config.state.workflows.records[id]
    await config.saveWorkflow({ id, name: '改名后流程', description: 'd', resources: ['source'], access: { scope: 'public' } }, { expectedRevision: record.draft.revision })
    await config.publishWorkflow(id)
  })
  assert.equal(renamed.status, 'failed')
  assert.equal(renamed.error.code, 'WORKFLOW_BINDING_INVALID')
  assert.equal(renamed.mode, 'local')

  const tightened = await runCase('收紧流程', async id => {
    const record = config.state.workflows.records[id]
    await config.saveWorkflow({ id, name: '收紧流程', description: 'd', resources: ['source'], access: { scope: 'nodes', nodeIds: [randomUUID()] } }, { expectedRevision: record.draft.revision })
    await config.publishWorkflow(id)
  })
  assert.equal(tightened.status, 'failed')
  assert.equal(tightened.error.code, 'WORKFLOW_BINDING_INVALID')
  assert.equal(tightened.mode, 'local')

  const unchanged = await runCase('正常流程', async () => {})
  assert.equal(unchanged.status, 'failed')
  assert.notEqual(unchanged.error.code, 'WORKFLOW_BINDING_INVALID', '有效绑定不得在执行前复核被拒绝')
  assert.equal(unchanged.mode, 'local')
})
