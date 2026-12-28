import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_SCHEDULING_GUIDANCE, DEFAULT_WORK_MODE, SCHEDULING_GUIDANCES, WORKFLOW_ACCESS_SCOPES, WORK_MODES,
  countPublishedNames, filterAutoInferenceCandidates, filterWorkflowsByAccess, findWorkflowsByPublishedName,
  isPublishedNameAvailable, isUuid, normalizeAccessScope, normalizeNodePolicy, normalizeSchedulingGuidance,
  normalizeTaskControls, normalizeWorkMode, normalizeWorkflowAccess, workflowAllows,
} from '../lib/access-policy.mjs'

test('三组枚举常量与取值归一：非法与缺失回默认', () => {
  assert.deepEqual(WORK_MODES, ['resource', 'workflow-auto', 'workflow-strict'])
  assert.equal(DEFAULT_WORK_MODE, 'resource')
  assert.deepEqual(SCHEDULING_GUIDANCES, ['declared', 'inferred', 'global'])
  assert.equal(DEFAULT_SCHEDULING_GUIDANCE, 'inferred')
  assert.deepEqual(WORKFLOW_ACCESS_SCOPES, ['public', 'owner', 'explicit', 'nodes'])
  assert.equal(normalizeWorkMode('workflow-auto'), 'workflow-auto')
  assert.equal(normalizeWorkMode('workflow-strict'), 'workflow-strict')
  assert.equal(normalizeWorkMode('bogus'), 'resource')
  assert.equal(normalizeWorkMode(undefined), 'resource')
  assert.equal(normalizeWorkMode(null), 'resource')
  assert.equal(normalizeWorkMode({}), 'resource')
  assert.equal(normalizeSchedulingGuidance('declared'), 'declared')
  assert.equal(normalizeSchedulingGuidance('global'), 'global')
  assert.equal(normalizeSchedulingGuidance('inferred'), 'inferred')
  assert.equal(normalizeSchedulingGuidance('nope'), 'inferred')
  assert.equal(normalizeSchedulingGuidance(42), 'inferred')
  assert.equal(normalizeAccessScope('nodes'), 'nodes')
  assert.equal(normalizeAccessScope('public'), 'public')
  assert.equal(normalizeAccessScope('explicit'), 'explicit')
  assert.equal(normalizeAccessScope('owner'), 'owner')
  assert.equal(normalizeAccessScope('Nodes'), 'owner')
  assert.equal(normalizeAccessScope(undefined), 'owner')
})

test('normalizeNodePolicy：默认、布尔强制与未知字段丢弃', () => {
  assert.deepEqual(normalizeNodePolicy({}), { workMode: 'resource', allowForward: true, allowExecute: true, schedulingGuidance: 'inferred' })
  assert.deepEqual(normalizeNodePolicy(null), { workMode: 'resource', allowForward: true, allowExecute: true, schedulingGuidance: 'inferred' })
  assert.deepEqual(normalizeNodePolicy({ workMode: 'workflow-strict', allowForward: false, allowExecute: false, schedulingGuidance: 'global' }), { workMode: 'workflow-strict', allowForward: false, allowExecute: false, schedulingGuidance: 'global' })
  assert.equal(normalizeNodePolicy({ allowForward: 'true', allowExecute: 0 }).allowForward, true)
  assert.equal(normalizeNodePolicy({ allowForward: 'true', allowExecute: 0 }).allowExecute, true)
  assert.equal(normalizeNodePolicy({ workMode: 'x', schedulingGuidance: 'y' }).workMode, 'resource')
  assert.deepEqual(Object.keys(normalizeNodePolicy({ workMode: 'resource', extra: 'drop-me' })).sort(), ['allowExecute', 'allowForward', 'schedulingGuidance', 'workMode'])
})

test('isUuid 与节点服务同一 UUID 格式', () => {
  assert.equal(isUuid(randomUUID()), true)
  assert.equal(isUuid('123e4567-e89b-12d3-a456-426614174000'), true)
  assert.equal(isUuid('123E4567-E89B-12D3-A456-426614174000'), true)
  assert.equal(isUuid(''), false)
  assert.equal(isUuid('not-a-uuid'), false)
  assert.equal(isUuid('123e4567-e89b-02d3-a456-426614174000'), false)
  assert.equal(isUuid('123e4567-e89b-12d3-c456-426614174000'), false)
  assert.equal(isUuid('123e4567e89b12d3a456426614174000'), false)
  assert.equal(isUuid(42), false)
  assert.equal(isUuid(null), false)
})

test('normalizeTaskControls：目标节点可选且缺省归一为 null，非空非法 UUID 才报错', () => {
  const id = randomUUID()
  assert.deepEqual(normalizeTaskControls({ targetNodeId: id }), { targetNodeId: id, workflowName: null })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: id, workflowName: null }), { targetNodeId: id, workflowName: null })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: '  ' + id + '  ' }), { targetNodeId: id, workflowName: null })
  assert.deepEqual(normalizeTaskControls({}), { targetNodeId: null, workflowName: null })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: null }), { targetNodeId: null, workflowName: null })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: '' }), { targetNodeId: null, workflowName: null })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: '   ' }), { targetNodeId: null, workflowName: null })
  assert.throws(() => normalizeTaskControls({ targetNodeId: 'node-1' }), error => error.code === 'TARGET_NODE_ID_INVALID' && error.status === 400)
  assert.throws(() => normalizeTaskControls({ targetNodeId: 42 }), error => error.code === 'TARGET_NODE_ID_INVALID')
})

test('normalizeTaskControls：无目标节点与只有工作流名称两种情况，名称仅去外层空白且不改名', () => {
  const id = randomUUID()
  assert.deepEqual(normalizeTaskControls({ workflowName: '  读取源码  ' }), { targetNodeId: null, workflowName: '读取源码' })
  assert.deepEqual(normalizeTaskControls({ targetNodeId: id, workflowName: 'Read Code' }), { targetNodeId: id, workflowName: 'Read Code' })
  const kept = normalizeTaskControls({ targetNodeId: id, workflowName: '  读取源码 Report  ' })
  assert.equal(kept.workflowName, '读取源码 Report')
  const input = { targetNodeId: id, workflowName: ' 原样 ' }
  normalizeTaskControls(input)
  assert.equal(input.workflowName, ' 原样 ')
  assert.throws(() => normalizeTaskControls({ workflowName: '   ' }), error => error.code === 'WORKFLOW_NAME_INVALID' && error.status === 400)
  assert.throws(() => normalizeTaskControls({ targetNodeId: id, workflowName: 42 }), error => error.code === 'WORKFLOW_NAME_INVALID')
})

test('normalizeWorkflowAccess：默认 owner、nodes 名单去重过滤、其他 scope 清空名单', () => {
  const idA = randomUUID(); const idB = randomUUID()
  assert.deepEqual(normalizeWorkflowAccess(undefined), { scope: 'owner', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess(null), { scope: 'owner', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'public', nodeIds: [idA] }), { scope: 'public', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'explicit', nodeIds: 'x' }), { scope: 'explicit', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'everyone', nodeIds: [idA] }), { scope: 'owner', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'nodes', nodeIds: [idA, idA, idB, 'bad', 7, null, idB] }), { scope: 'nodes', nodeIds: [idA, idB] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'nodes' }), { scope: 'nodes', nodeIds: [] })
  assert.deepEqual(normalizeWorkflowAccess({ scope: 'nodes', nodeIds: ['bad-id'] }), { scope: 'nodes', nodeIds: [] })
  const source = { scope: 'nodes', nodeIds: [idA] }
  const normalized = normalizeWorkflowAccess(source)
  normalized.nodeIds.push(idB)
  assert.deepEqual(source.nodeIds, [idA])
})

test('workflowAllows：各 scope 判定，owner 无隐含豁免，explicit 仅显式可用', () => {
  const owner = randomUUID(); const peer = randomUUID(); const other = randomUUID()
  assert.equal(workflowAllows({ scope: 'public' }, { callerNodeId: peer, ownerNodeId: owner }), true)
  assert.equal(workflowAllows({ scope: 'public' }, { callerNodeId: '', ownerNodeId: '' }), true)
  assert.equal(workflowAllows({ scope: 'owner' }, { callerNodeId: owner, ownerNodeId: owner }), true)
  assert.equal(workflowAllows({ scope: 'owner' }, { callerNodeId: peer, ownerNodeId: owner }), false)
  assert.equal(workflowAllows({ scope: 'owner' }, { callerNodeId: '', ownerNodeId: '' }), false)
  assert.equal(workflowAllows({ scope: 'explicit' }, { callerNodeId: peer, ownerNodeId: owner, explicit: true }), true)
  assert.equal(workflowAllows({ scope: 'explicit' }, { callerNodeId: owner, ownerNodeId: owner, explicit: false }), false)
  assert.equal(workflowAllows({ scope: 'explicit' }, { callerNodeId: peer, ownerNodeId: owner }), false)
  assert.equal(workflowAllows({ scope: 'nodes', nodeIds: [peer] }, { callerNodeId: peer, ownerNodeId: owner }), true)
  assert.equal(workflowAllows({ scope: 'nodes', nodeIds: [peer] }, { callerNodeId: owner, ownerNodeId: owner }), false)
  assert.equal(workflowAllows({ scope: 'nodes', nodeIds: [peer] }, { callerNodeId: other, ownerNodeId: owner }), false)
  assert.equal(workflowAllows({ scope: 'nodes', nodeIds: [] }, { callerNodeId: owner, ownerNodeId: owner }), false)
  assert.equal(workflowAllows({ scope: 'nodes', nodeIds: [peer] }, { callerNodeId: '', ownerNodeId: owner }), false)
  assert.equal(workflowAllows(undefined, { callerNodeId: peer, ownerNodeId: peer }), true)
  assert.equal(workflowAllows(undefined, { callerNodeId: peer, ownerNodeId: owner }), false)
})

test('候选过滤：自动推断只返回允许项且 explicit 范围被排除', () => {
  const owner = randomUUID(); const peer = randomUUID(); const other = randomUUID()
  const workflows = [
    { name: '公开', access: { scope: 'public', nodeIds: [] } },
    { name: '属主', access: { scope: 'owner', nodeIds: [] } },
    { name: '显式', access: { scope: 'explicit', nodeIds: [] } },
    { name: '名单内', access: { scope: 'nodes', nodeIds: [peer] } },
    { name: '名单外', access: { scope: 'nodes', nodeIds: [other] } },
    { name: '缺省', access: undefined },
  ]
  assert.deepEqual(filterAutoInferenceCandidates(workflows, { callerNodeId: peer, ownerNodeId: owner }).map(item => item.name), ['公开', '名单内'])
  assert.deepEqual(filterAutoInferenceCandidates(workflows, { callerNodeId: owner, ownerNodeId: owner }).map(item => item.name), ['公开', '属主', '缺省'])
  assert.deepEqual(filterAutoInferenceCandidates(workflows, { callerNodeId: peer, ownerNodeId: owner }).some(item => item.name === '显式'), false)
  assert.deepEqual(filterWorkflowsByAccess(workflows, { callerNodeId: owner, ownerNodeId: owner, explicit: true }).map(item => item.name), ['公开', '属主', '显式', '缺省'])
  assert.deepEqual(filterWorkflowsByAccess(null, { callerNodeId: peer }), [])
  assert.deepEqual(filterAutoInferenceCandidates(workflows, { callerNodeId: '', ownerNodeId: '' }).map(item => item.name), ['公开'])
})

function nameRecords() {
  return {
    a: { id: 'a', archived: false, published: { name: '报告' } },
    b: { id: 'b', archived: false, published: { name: '报告' } },
    c: { id: 'c', archived: false, published: { name: 'report' } },
    d: { id: 'd', archived: true, published: { name: '报告' } },
    e: { id: 'e', archived: false, published: null },
    f: { id: 'f', archived: false, draft: { name: '报告' }, published: null },
  }
}

test('同名查询：精确匹配、归档与未发布不计、历史重名可识别不随机选', () => {
  const records = nameRecords()
  assert.deepEqual(findWorkflowsByPublishedName(records, '报告').map(record => record.id), ['a', 'b'])
  assert.deepEqual(findWorkflowsByPublishedName(records, 'report').map(record => record.id), ['c'])
  assert.deepEqual(findWorkflowsByPublishedName(records, 'Report'), [])
  assert.deepEqual(findWorkflowsByPublishedName(records, ' 报告 '), [])
  assert.deepEqual(findWorkflowsByPublishedName(records, ''), [])
  assert.deepEqual(findWorkflowsByPublishedName(null, '报告'), [])
  const counts = countPublishedNames(records)
  assert.equal(counts.get('报告'), 2)
  assert.equal(counts.get('report'), 1)
  assert.equal(counts.has(''), false)
  assert.equal(counts.size, 2)
  assert.equal(isPublishedNameAvailable(records, '新名称'), true)
  assert.equal(isPublishedNameAvailable(records, '报告'), false)
  assert.equal(isPublishedNameAvailable(records, '报告', { excludeId: 'a' }), false)
  assert.equal(isPublishedNameAvailable(records, 'report', { excludeId: 'c' }), true)
  assert.equal(isPublishedNameAvailable(records, 'report', { excludeId: 'a' }), false)
  const released = { x: { id: 'x', archived: true, published: { name: '唯一名称' } } }
  assert.equal(isPublishedNameAvailable(released, '唯一名称'), true)
})
