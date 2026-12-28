import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeService } from '../lib/node-service.mjs'
import { WebTaskServer } from '../lib/web-server.mjs'
import { TaskCenter } from '../lib/task-center.mjs'
import { taskFileResponse, dispatchRpc } from '../index.js'

const log = { info() {}, warn() {}, error() {} }

async function harness(t) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-task-center-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const nodeService = new NodeService({
    rootDir: join(temp, 'node'),
    defaultConfig: { enabled: true, host: '127.0.0.1', port: 0, acceptWorkflows: ['probe', 'file-echo'] },
  })
  await nodeService.init()
  const center = new TaskCenter({ nodeService, logger: log })
  return { temp, nodeService, center }
}

async function addNodeTask(nodeService, overrides = {}) {
  const created = await nodeService.createTask({
    title: 'helloword',
    description: '接受探测指令 探测回复 好',
    workflow: 'probe',
    probeReply: '好',
    ...overrides,
  }, { trigger: { kind: 'agent' } })
  return nodeService.waitForTask(created.taskId, { timeoutMs: 3000 })
}

test('任务中心只投影节点任务，详情可读且不泄露内部路径', async t => {
  const h = await harness(t)
  const node = await addNodeTask(h.nodeService)
  const nodeFile = await h.nodeService.addFile(node.taskId, { name: '说明.txt', mediaType: 'text/plain', role: 'output', data: Buffer.from('节点任务文件') })

  const listed = await h.center.list()
  assert.equal(listed.counts.total, 1)
  assert.equal(listed.counts.byType.node, 1)
  assert.equal(listed.tasks.length, 1)
  const item = listed.tasks[0]
  assert.equal(item.id, node.taskId)
  assert.equal(item.type, 'node')
  assert.equal(item.typeLabel, '通用任务')
  assert.equal(item.statusGroup, 'succeeded')
  assert.equal(item.fileCount, 1)
  assert.equal(item.selfChecked, false)
  assert.equal(item.workflowMatched, null)
  assert.equal(item.matchedWorkflowName, '')
  assert.equal(JSON.stringify(listed).includes(h.temp), false)
  assert.equal(JSON.stringify(listed).includes('sourceAssessment'), false)

  const detail = await h.center.get(node.taskId)
  assert.equal(detail.title, 'helloword')
  assert.equal(detail.result.summary, '好')
  assert.equal(detail.description, '接受探测指令 探测回复 好')
  assert.equal(detail.files.length, 1)
  assert.equal(detail.files[0].name, '说明.txt')
  assert.equal(detail.files[0].fileId, nodeFile.fileId)
  assert.match(detail.files[0].downloadPath, new RegExp(`^/api/tasks/${node.taskId}/files/`))
  assert.equal(detail.selfChecked, false)
  assert.equal(detail.workflowMatched, null)
  assert.equal(detail.matchedWorkflowName, '')
  assert.equal(JSON.stringify(detail).includes('nodeDownloadUrl'), false)
  assert.equal(JSON.stringify(detail).includes('sourceAssessment'), false)
  assert.equal(JSON.stringify(detail).includes(h.temp), false)
})

test('任务中心读模型输出工作流匹配三态、截断匹配工作流名并纳入搜索', async () => {
  const base = { status: 'succeeded', description: '描述', createdAt: '2026-12-25T08:00:00.000Z', updatedAt: '2026-12-25T08:01:00.000Z', files: [], result: { summary: '' } }
  const matched = { ...base, taskId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '匹配任务', workflowMatched: true, matchedWorkflowId: 'wf-1', matchedWorkflowName: '发布流程' }
  const unmatched = { ...base, taskId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: '未匹配任务', workflowMatched: false, matchedWorkflowId: null, matchedWorkflowName: null }
  const unevaluated = { ...base, taskId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', title: '未评估任务' }
  const longName = { ...base, taskId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: '长名任务', workflowMatched: true, matchedWorkflowName: '流'.repeat(300) }
  const tasks = [matched, unmatched, unevaluated, longName]
  const center = new TaskCenter({ nodeService: { listTasks: async () => tasks, getTask: id => tasks.find(item => item.taskId === id) || null }, logger: log })

  const listed = await center.list()
  assert.equal(listed.total, 4)
  const byId = Object.fromEntries(listed.tasks.map(item => [item.id, item]))
  assert.equal(byId[matched.taskId].workflowMatched, true)
  assert.equal(byId[matched.taskId].matchedWorkflowName, '发布流程')
  assert.equal(byId[matched.taskId].workflowMatchLabel, '工作流匹配 · 发布流程')
  assert.equal(byId[unmatched.taskId].workflowMatched, false)
  assert.equal(byId[unmatched.taskId].matchedWorkflowName, '')
  assert.equal(byId[unmatched.taskId].workflowMatchLabel, '未匹配工作流')
  assert.equal(byId[unevaluated.taskId].workflowMatched, null)
  assert.equal('workflowMatchLabel' in byId[unevaluated.taskId], false)
  assert.equal(byId[unevaluated.taskId].matchedWorkflowName, '')
  assert.equal(byId[longName.taskId].matchedWorkflowName, '流'.repeat(200))
  assert.equal(byId[longName.taskId].workflowMatchLabel, '工作流匹配 · ' + '流'.repeat(200))

  const detail = await center.get(matched.taskId)
  assert.equal(detail.workflowMatched, true)
  assert.equal(detail.matchedWorkflowName, '发布流程')
  assert.equal(detail.workflowMatchLabel, '工作流匹配 · 发布流程')

  const nameSearch = await center.list({ q: '发布流程' })
  assert.deepEqual(nameSearch.tasks.map(item => item.id), [matched.taskId])
  const matchedSearch = await center.list({ q: '工作流匹配' })
  assert.deepEqual(matchedSearch.tasks.map(item => item.id).sort(), [longName.taskId, matched.taskId].sort())
  const unmatchedSearch = await center.list({ q: '未匹配工作流' })
  assert.deepEqual(unmatchedSearch.tasks.map(item => item.id), [unmatched.taskId])
})

test('DSH RPC 只接受节点任务；旧 BF 任务号和旧 RPC 已不存在', async t => {
  const h = await harness(t)
  const node = await addNodeTask(h.nodeService)
  const ctx = { nodeService: h.nodeService, taskCenter: h.center, webServer: null, nodeConfiguration: null }
  const list = await dispatchRpc('tasks.list', { status: 'succeeded' }, ctx)
  assert.equal(list.total, 1)
  assert.equal(list.tasks[0].id, node.taskId)
  const detail = await dispatchRpc('tasks.get', { id: node.taskId }, ctx)
  assert.equal(detail.task.id, node.taskId)
  await assert.rejects(() => dispatchRpc('tasks.get', { id: 'BF-20261223-002' }, ctx), error => error.code === 'TASK_NOT_FOUND' && error.status === 404)
  await assert.rejects(() => dispatchRpc('tasks.get', { id: 'not-a-task' }, ctx), error => error.code === 'TASK_NOT_FOUND' && error.status === 404)
  await assert.rejects(() => dispatchRpc('pipeline.save', {}, ctx), error => error.code === 'bugfix/unknown-method')
  await assert.rejects(() => dispatchRpc('job.retry', {}, ctx), error => error.code === 'bugfix/unknown-method')
  const missing = await h.center.list({ q: 'BF-2026' })
  assert.equal(missing.total, 0)
})

test('DSH 登录态文件响应流式返回节点清单文件并拒绝缺失文件', async t => {
  const h = await harness(t)
  const node = await addNodeTask(h.nodeService)
  const file = await h.nodeService.addFile(node.taskId, { name: 'dsh-report.md', mediaType: 'text/markdown', role: 'output', data: Buffer.from('# DSH 文件路由报告\n\n正文\n') })
  const response = await taskFileResponse(new Request(`http://localhost/api/dsh-dev-worker-mesh/file?taskId=${node.taskId}&key=${file.fileId}`), h.center)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/markdown/)
  assert.match(response.headers.get('content-disposition'), /dsh-report\.md/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(await response.text(), '# DSH 文件路由报告\n\n正文\n')
  const missing = await taskFileResponse(new Request(`http://localhost/api/dsh-dev-worker-mesh/file?taskId=${node.taskId}&key=missing`), h.center)
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error.code, 'FILE_NOT_FOUND')
  const legacy = await taskFileResponse(new Request('http://localhost/api/dsh-dev-worker-mesh/file?taskId=BF-20261223-004&key=0'), h.center)
  assert.equal(legacy.status, 404)
})

test('搜索与状态筛选共用节点任务目录，计数保持准确', async t => {
  const h = await harness(t)
  const probe = await addNodeTask(h.nodeService)
  const second = await addNodeTask(h.nodeService, { title: '卖出保证金告警检查', description: '查看卖出保证金告警展示' })
  const failed = await addNodeTask(h.nodeService, { title: '失败任务', workflow: 'fail' })

  const all = await h.center.list()
  assert.equal(all.counts.total, 3)
  assert.equal(all.counts.byType.node, 3)
  assert.equal(all.counts.byStatus.succeeded, 2)
  assert.equal(all.counts.byStatus.failed, 1)

  const succeeded = await h.center.list({ status: 'succeeded' })
  assert.deepEqual(succeeded.tasks.map(item => item.id).sort(), [probe.taskId, second.taskId].sort())
  const failedList = await h.center.list({ status: 'failed' })
  assert.deepEqual(failedList.tasks.map(item => item.id), [failed.taskId])
  const search = await h.center.list({ q: '卖出保证金' })
  assert.deepEqual(search.tasks.map(item => item.id), [second.taskId])
  const nodeSearch = await h.center.list({ q: second.taskId.slice(0, 8), type: 'node' })
  assert.deepEqual(nodeSearch.tasks.map(item => item.id), [second.taskId])
  const legacyType = await h.center.list({ type: 'repair' })
  assert.equal(legacyType.total, 0)
  const none = await h.center.list({ q: '不存在的关键词' })
  assert.equal(none.total, 0)

  const page = await h.center.list({ limit: 1, offset: 1 })
  assert.equal(page.total, 3)
  assert.equal(page.tasks.length, 1)
})

test('网页任务中心只展示节点任务，鉴权与文件下载保持，旧提交入口已删除', async t => {
  const h = await harness(t)
  const node = await addNodeTask(h.nodeService)
  const nodeBytes = Buffer.from('0123456789abcdef')
  const nodeFile = await h.nodeService.addFile(node.taskId, { name: '结果.txt', mediaType: 'text/plain', role: 'output', data: nodeBytes })
  const web = new WebTaskServer({ nodeService: h.nodeService, getPassphrase: async () => 'test-passphrase-123', logger: log })
  await web.start({ enabled: true, host: '127.0.0.1', port: 0 })
  t.after(() => web.stop())
  const base = `http://127.0.0.1:${web.boundPort}`

  assert.equal((await fetch(base + '/api/tasks')).status, 401)
  assert.equal((await fetch(base + '/api/tasks/' + node.taskId)).status, 401)
  assert.equal((await fetch(base + '/api/tasks/' + node.taskId + '/files/' + nodeFile.fileId)).status, 401)
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'test-passphrase-123' }) })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0] || ''
  const headers = { cookie }

  const listResponse = await fetch(base + '/api/tasks?status=succeeded', { headers })
  assert.equal(listResponse.status, 200)
  const list = await listResponse.json()
  assert.equal(list.ok, true)
  assert.equal(list.total, 1)
  assert.equal(list.tasks[0].id, node.taskId)
  assert.equal(list.tasks[0].typeLabel, '通用任务')
  assert.equal(list.counts.byType.node, 1)

  const detailResponse = await fetch(base + '/api/tasks/' + node.taskId, { headers })
  assert.equal(detailResponse.status, 200)
  const detail = (await detailResponse.json()).task
  assert.equal(detail.result.summary, '好')
  assert.equal(detail.files[0].fileId, nodeFile.fileId)
  const download = await fetch(base + detail.files[0].downloadPath, { headers })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), nodeBytes)
  const range = await fetch(base + detail.files[0].downloadPath, { headers: { ...headers, range: 'bytes=2-5' } })
  assert.equal(range.status, 206)
  assert.equal(await range.text(), '2345')
  assert.equal((await fetch(base + detail.files[0].downloadPath)).status, 401)

  const legacy = await fetch(base + '/api/tasks/BF-20261223-002', { headers })
  assert.equal(legacy.status, 404)
  assert.equal((await legacy.json()).error.code, 'TASK_NOT_FOUND')
  const removed = await fetch(base + '/api/feedback', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'x', text: 'y' }) })
  assert.equal(removed.status, 404)
  assert.equal((await fetch(base + '/api/tasks/' + node.taskId + '/files/not-a-file', { headers })).status, 404)
  assert.equal(JSON.stringify(detail).includes(h.temp), false)
})

test('任务读模型可选投影目标节点、要求的工作流名称与绑定的工作流；旧任务缺字段时照常', async () => {
  const base = { status: 'succeeded', description: '描述', createdAt: '2026-12-26T08:00:00.000Z', updatedAt: '2026-12-26T08:01:00.000Z', files: [], result: { summary: '' } }
  const nodeId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  const targeted = {
    ...base, taskId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', title: '指定任务', targetNodeId: nodeId, workflowName: '发布流程',
    selectedWorkflow: { nodeId, workflowId: 'wf-9', workflowName: '发布流程', revision: 3, selectedBy: 'source-node' },
  }
  const partial = {
    ...base, taskId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: '部分绑定',
    selectedWorkflow: { nodeId: '99999999-9999-4999-8999-999999999999' },
  }
  const legacy = { ...base, taskId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '旧任务' }
  const tasks = [targeted, partial, legacy]
  const center = new TaskCenter({ nodeService: { listTasks: async () => tasks, getTask: id => tasks.find(item => item.taskId === id) || null }, logger: log })

  const listed = await center.list()
  assert.equal(listed.total, 3)
  const byId = Object.fromEntries(listed.tasks.map(item => [item.id, item]))
  assert.equal(byId[targeted.taskId].targetNodeId, nodeId)
  assert.equal(byId[targeted.taskId].requestedWorkflowName, '发布流程')
  assert.deepEqual(byId[targeted.taskId].selectedWorkflow, { nodeId, workflowId: 'wf-9', workflowName: '发布流程', revision: 3, selectedBy: 'source-node' })
  assert.deepEqual(byId[partial.taskId].selectedWorkflow, { nodeId: '99999999-9999-4999-8999-999999999999', workflowId: '', workflowName: '', revision: null, selectedBy: '' })
  assert.equal('targetNodeId' in byId[partial.taskId], false)
  assert.equal('requestedWorkflowName' in byId[partial.taskId], false)
  assert.equal('targetNodeId' in byId[legacy.taskId], false)
  assert.equal('requestedWorkflowName' in byId[legacy.taskId], false)
  assert.equal('selectedWorkflow' in byId[legacy.taskId], false)

  const detail = await center.get(targeted.taskId)
  assert.equal(detail.targetNodeId, nodeId)
  assert.equal(detail.requestedWorkflowName, '发布流程')
  assert.equal(detail.selectedWorkflow.workflowName, '发布流程')
  assert.equal(detail.selectedWorkflow.revision, 3)
  assert.equal(detail.selectedWorkflow.nodeId, nodeId)
  const json = JSON.stringify(detail)
  assert.equal(json.includes('admittedPermissions'), false, '不投影节点内部权限配置')
  assert.equal(json.includes('ceiling'), false)
  assert.equal(json.includes('credential'), false)

  const nameSearch = await center.list({ q: '发布流程' })
  assert.deepEqual(nameSearch.tasks.map(item => item.id), [targeted.taskId])
  const nodeSearch = await center.list({ q: nodeId })
  assert.deepEqual(nodeSearch.tasks.map(item => item.id), [targeted.taskId])
})
