import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFlowNodePrompt, createDshWorkRunner, FLOW_TOOL_NAME } from '../lib/dsh-work-runner.mjs'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const settle = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await settle(20)
  }
  return Boolean(predicate())
}

function createFlowHarness() {
  const log = []
  const listeners = new Map()
  const registrations = []
  const harness = {
    log,
    registrations,
    agents: [],
    replyQueue: [],
    permissionSets: [],
    attachCalls: [],
    presetResolves: [],
    requestedServices: [],
    flushCount: 0,
    createDelays: [],
    createCount: 0,
    flushDelayMs: 0,
    toolMode: 'ok',
  }
  const emit = (event, ...args) => {
    for (const handler of [...(listeners.get(event) || [])]) handler(...args)
  }
  const runTurn = async record => {
    const agent = record.agent
    emit('session/event', agent.session, { type: 'turn/start', seq: ++agent.session.seq })
    await tick()
    const reply = record.replies.length ? record.replies.shift() : { text: '任务完成。' }
    if (reply.hang) await new Promise(resolve => { record.unhang = resolve })
    if (record.cancelled) {
      emit('session/event', agent.session, { type: 'turn/end', seq: ++agent.session.seq, data: { reason: { kind: 'aborted' } } })
      agent.status = 'idle'
      return
    }
    for (const call of reply.toolCalls || []) {
      const registration = registrations.find(item => item.agent === agent && item.definition.name === FLOW_TOOL_NAME)
      const result = await registration.definition.execute(call.args ?? {}, call.exec ?? {})
      record.toolResults.push(result)
    }
    if (reply.agentError) emit('agent/error', { agent, error: reply.agentError })
    if (reply.text !== undefined) {
      emit('session/event', agent.session, { type: 'assistant/message', seq: ++agent.session.seq, data: { message: { content: [{ type: 'text', text: reply.text }] } } })
    }
    emit('session/event', agent.session, { type: 'turn/end', seq: ++agent.session.seq, data: { reason: reply.reason || { kind: 'completed' } } })
    agent.status = 'idle'
  }
  const createAgentRecord = sessionId => {
    const record = {
      sessionId,
      prompts: [],
      replies: [...(harness.replyQueue.shift() || [])],
      toolResults: [],
      activity: null,
      cancelCount: 0,
      cancelled: false,
      disposed: false,
      unhang: null,
    }
    const agent = {
      session: { id: sessionId, seq: 0 },
      status: 'idle',
      ctx: harness.toolMode === 'missing' ? {} : {
        tools: {
          register(definition) {
            if (harness.toolMode === 'throws') throw new Error('工具注册被策略拒绝')
            registrations.push({ agent, definition })
            return () => {}
          },
        },
      },
      followup(input) {
        const parts = Array.isArray(input?.content) ? input.content : []
        record.prompts.push(parts.filter(part => part?.type === 'text').map(part => part.text).join(''))
        record.cancelled = false
        agent.status = 'running'
        record.activity = runTurn(record)
      },
      async whenIdle() {
        while (record.activity) {
          const current = record.activity
          await current
          if (record.activity === current) break
        }
      },
      cancel() {
        record.cancelCount++
        record.cancelled = true
        record.unhang?.()
        record.unhang = null
      },
    }
    record.agent = agent
    harness.agents.push(record)
    return record
  }
  const ctx = {
    get(name) {
      harness.requestedServices.push(name)
      if (name === 'agents') return {
        async create(options) {
          log.push('agents.create')
          const delay = harness.createDelays[harness.createCount] || 0
          harness.createCount++
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          const record = createAgentRecord(options.sessionId)
          record.createOptions = options
          const agentCtx = { get: key => (key === 'workingDirectory' ? { set: async (_agent, cwd) => { log.push('set-cwd:' + cwd) } } : undefined) }
          await options.setup?.(agentCtx, record.agent)
          return { agent: record.agent, dispose: async () => { record.disposed = true; log.push('dispose:' + record.sessionId) } }
        },
      }
      if (name === 'agentPresets') return {
        async resolve(id) { harness.presetResolves.push(id); return { id } },
        async mount() { log.push('preset-mount') },
      }
      if (name === 'permissionPresets') return {
        resolve(preset) { harness.permissionSets.push(['resolve', preset]) },
        set(session, preset) { harness.permissionSets.push(['set', session.id, preset]) },
      }
      if (name === 'sessions') return { async flush() { harness.flushCount++; if (harness.flushDelayMs) await new Promise(resolve => setTimeout(resolve, harness.flushDelayMs)) } }
      return undefined
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(handler)
      return () => {
        const list = listeners.get(event) || []
        const index = list.indexOf(handler)
        if (index !== -1) list.splice(index, 1)
      }
    },
  }
  harness.ctx = ctx
  return harness
}

function createFlowRunner(harness, options = {}) {
  return createDshWorkRunner(harness.ctx, {
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
    ...(options.workspaceGroup ? { workspaceGroup: options.workspaceGroup } : {}),
    ...(options.localContextProvider ? { localContextProvider: options.localContextProvider } : {}),
  })
}

async function withTempTaskDirs(run) {
  const dir = await mkdtemp(join(tmpdir(), 'flow-work-runner-'))
  try {
    const workspaceDir = join(dir, 'tasks', 'task-1', 'workspace')
    const deliverablesDir = join(workspaceDir, 'deliverables')
    await mkdir(deliverablesDir, { recursive: true })
    return await run({ dir, workspaceDir, deliverablesDir })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const rootFlow = () => ({
  name: '根节点',
  task: '根任务',
  outcomes: [
    { label: '继续', next: { name: '第二节点', task: '第二节点任务', outcomes: [{ label: '完成', next: null, newSession: false }] }, newSession: false },
    { label: '结束', next: null, newSession: false },
  ],
})

const flowSampleContext = {
  nodeId: 'node-flow-01',
  node: { name: '构建节点', description: '', revision: 2 },
  environment: { platform: 'linux', arch: 'x64', release: '6.5.0', hostname: 'FLOW-01', nodeVersion: 'v22.11.0' },
  selfCheck: { completed: true, canStart: true, state: 'ready' },
  resources: [{ id: 'local-src', name: '源码', kind: 'local', ceiling: ['read'], provenActions: ['read'], status: 'ok' }],
  workflows: [{ id: 'wf-flow', name: '发布流程', description: '构建并发布', resources: ['源码'], available: true, selfChecked: true, flowSummary: '' }],
}

test('同 session 连续两节点复用同一 handle，两次 followup 且第二次提示是新节点任务与可用结论', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([
    { text: '第一节点回答', toolCalls: [{ args: { conclusion: '继续' } }] },
    { text: '第二节点回答' },
  ])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: '流程任务', description: '任务描述内容', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 2)
  const [first, second] = harness.agents[0].prompts
  assert.match(first, /根任务/)
  assert.match(first, /任务描述：任务描述内容/)
  assert.match(first, /继续/)
  assert.match(first, /结束/)
  assert.ok(first.includes(FLOW_TOOL_NAME))
  assert.match(first, /## dev-worker-mesh 插件简报/)
  assert.match(first, /CANNOT_COMPLETE: 原因/)
  assert.equal(first.includes('由上一节点的结论'), false)
  assert.match(second, /第二节点任务/)
  assert.match(second, /完成/)
  assert.match(second, /由上一节点的结论「继续」触发/)
  assert.equal(second.includes('第一节点回答'), false)
  assert.equal(result.summary, '第二节点回答')
  assert.deepEqual(harness.agents[0].toolResults[0], { ok: true, accepted: true, conclusion: '继续' })
  assert.equal(harness.agents[0].disposed, true)
  assert.ok(harness.flushCount >= 1)
}))

test('独立 session 创建第二个会话，旧 handle 收尾后才开始，提示只含新任务与上一结论名', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '换会话', next: { name: '新会话节点', task: '新会话节点任务', outcomes: [{ label: '完成', next: null, newSession: false }] }, newSession: true }],
  }
  harness.replyQueue.push([{ text: '第一节点回答', toolCalls: [{ args: { conclusion: '换会话' } }] }])
  harness.replyQueue.push([{ text: '第二节点回答' }])
  const runner = createFlowRunner(harness, { workspaceGroup: { attach: async sessionId => { harness.attachCalls.push(sessionId) } } })
  const result = await runner({ title: '流程任务', description: '任务描述', workspaceDir, deliverablesDir, flow })
  assert.equal(harness.agents.length, 2)
  const [firstAgent, secondAgent] = harness.agents
  assert.match(firstAgent.sessionId, /^session-/)
  assert.match(secondAgent.sessionId, /^session-/)
  assert.notEqual(firstAgent.sessionId, secondAgent.sessionId)
  assert.equal(firstAgent.disposed, true)
  const createIndexes = []
  harness.log.forEach((entry, index) => { if (entry === 'agents.create') createIndexes.push(index) })
  const disposeIndex = harness.log.findIndex(entry => entry.startsWith('dispose:'))
  assert.ok(createIndexes.length === 2)
  assert.ok(disposeIndex > createIndexes[0])
  assert.ok(disposeIndex < createIndexes[1])
  assert.equal(secondAgent.prompts.length, 1)
  const secondPrompt = secondAgent.prompts[0]
  assert.match(secondPrompt, /新会话节点任务/)
  assert.match(secondPrompt, /换会话/)
  assert.equal(secondPrompt.includes('第一节点回答'), false)
  assert.equal(secondPrompt.includes('根任务'), false)
  assert.equal(secondPrompt.includes('任务描述'), false)
  assert.equal(result.summary, '第二节点回答')
  assert.deepEqual(harness.attachCalls, [firstAgent.sessionId, secondAgent.sessionId])
  assert.equal(harness.registrations.length, 2)
  assert.ok(harness.registrations.every(item => item.definition.name === FLOW_TOOL_NAME))
  assert.deepEqual(firstAgent.createOptions.agentOptions, { provider: 'provider-a', model: 'model-a' })
  assert.deepEqual(secondAgent.createOptions.agentOptions, firstAgent.createOptions.agentOptions)
  assert.deepEqual(firstAgent.createOptions.meta, secondAgent.createOptions.meta)
  assert.equal(harness.log.filter(entry => entry.startsWith('set-cwd:')).length, 2)
  assert.deepEqual(harness.presetResolves, ['standard'])
  assert.equal(harness.permissionSets.filter(item => item[0] === 'set').length, 2)
  assert.ok(harness.permissionSets.every(item => item.includes('danger-full-access')))
}))

test('未调用工具时单节点正常结束并以该节点回答作为 summary', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([{ text: '没有调用工具就完成了' }])
  const runner = createFlowRunner(harness)
  const flow = { name: '根节点', task: '根任务', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow })
  assert.equal(result.summary, '没有调用工具就完成了')
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 1)
}))

test('选择 next 为 null 的结论后正常结束，不开始新节点', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([
    { text: '选择了结束结论', toolCalls: [{ args: { conclusion: '结束' } }] },
  ])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(result.summary, '选择了结束结论')
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 1)
  assert.deepEqual(harness.agents[0].toolResults[0], { ok: true, accepted: true, conclusion: '结束' })
}))

test('首次有效选择后重复或冲突调用不改变选择', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [
      { label: 'A', next: { name: '分支A', task: '分支A任务', outcomes: [] }, newSession: false },
      { label: 'B', next: { name: '分支B', task: '分支B任务', outcomes: [] }, newSession: false },
    ],
  }
  harness.replyQueue.push([
    { text: '选择了A', toolCalls: [{ args: { conclusion: 'A' } }, { args: { conclusion: 'A' } }, { args: { conclusion: 'B' } }] },
    { text: '分支A回答' },
  ])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow })
  assert.deepEqual(harness.agents[0].toolResults, [
    { ok: true, accepted: true, conclusion: 'A' },
    { ok: true, accepted: false, conclusion: 'A' },
    { ok: true, accepted: false, conclusion: 'A' },
  ])
  assert.equal(harness.agents[0].prompts.length, 2)
  assert.match(harness.agents[0].prompts[1], /分支A任务/)
  assert.equal(harness.agents[0].prompts[1].includes('分支B任务'), false)
  assert.equal(result.summary, '分支A回答')
}))

test('无效结论不推进，无效后仍可选择有效结论', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '继续', next: { name: '下一节点', task: '下一节点任务', outcomes: [] }, newSession: false }],
  }
  harness.replyQueue.push([
    { text: '无效后选择了有效', toolCalls: [{ args: { conclusion: '不存在' } }, { args: { conclusion: '继续' } }] },
    { text: '下一节点回答' },
  ])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow })
  const [invalid, valid] = harness.agents[0].toolResults
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'UNKNOWN_CONCLUSION')
  assert.deepEqual(valid, { ok: true, accepted: true, conclusion: '继续' })
  assert.equal(harness.agents[0].prompts.length, 2)
  assert.match(harness.agents[0].prompts[1], /下一节点任务/)
  assert.equal(result.summary, '下一节点回答')
}))

test('只有无效结论时按成功自然结束', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([
    { text: '未选出有效结论', toolCalls: [{ args: { conclusion: '不存在' } }] },
  ])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(result.summary, '未选出有效结论')
  assert.equal(harness.agents[0].prompts.length, 1)
  assert.equal(harness.agents[0].toolResults[0].ok, false)
}))

test('结论工具仅注册在 agent 作用域，子代理代选被拒绝', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([{ text: '回答' }])
  const runner = createFlowRunner(harness)
  await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(harness.requestedServices.includes('tools'), false)
  assert.equal(harness.registrations.length, 1)
  const registration = harness.registrations[0]
  assert.equal(registration.definition.name, FLOW_TOOL_NAME)
  assert.equal(registration.definition.parameters.type, 'object')
  assert.equal(registration.definition.parameters.additionalProperties, false)
  assert.deepEqual(registration.definition.parameters.required, ['conclusion'])
  const rendered = registration.definition.output.render({}, { ok: true })
  assert.deepEqual(rendered, [{ type: 'text', text: '{"ok":true}' }])
  const denied = await registration.definition.execute({ conclusion: '继续' }, { agent: { foreign: true } })
  assert.deepEqual(denied, { ok: false, code: 'SUBAGENT_NOT_ALLOWED', message: '只有当前节点的 Agent 可以选择结论。' })
}))

test('最终 summary 来自最后节点，artifacts 在整任务共用目录正常收集', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '继续', next: { name: '交付节点', task: '交付节点任务', outcomes: [] }, newSession: false }],
  }
  harness.replyQueue.push([
    { text: '第一节点回答', toolCalls: [{ args: { conclusion: '继续' } }] },
    { text: '交付完成，产物 report.tar.gz' },
  ])
  await writeFile(join(deliverablesDir, 'report.tar.gz'), 'fake-archive')
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow })
  assert.equal(result.summary, '交付完成，产物 report.tar.gz')
  assert.deepEqual(result.artifacts.map(item => item.name), ['report.tar.gz'])
  assert.equal(harness.agents.length, 1)
}))

test('CANNOT_COMPLETE 文本在节点树路径不作为自动路由错误', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([{ text: 'CANNOT_COMPLETE: 当前节点缺少工具链' }])
  const runner = createFlowRunner(harness)
  const result = await runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(result.summary, 'CANNOT_COMPLETE: 当前节点缺少工具链')
}))

test('节点树路径的异常 turn 结束与 agent 错误维持原错误码', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const turnError = createFlowHarness()
  turnError.replyQueue.push([{ text: '', reason: { kind: 'error', error: { code: 'MODEL_ERROR', message: '模型中断' } } }])
  await assert.rejects(
    () => createFlowRunner(turnError)({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() }),
    error => error.code === 'WORK_EXECUTION_FAILED' && /MODEL_ERROR/.test(error.message),
  )
  const agentError = createFlowHarness()
  agentError.replyQueue.push([{ reason: { kind: 'interrupted' }, agentError: { code: 'AGENT_CRASH', message: '进程崩溃' } }])
  await assert.rejects(
    () => createFlowRunner(agentError)({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() }),
    error => error.code === 'WORK_EXECUTION_FAILED' && /AGENT_CRASH/.test(error.message),
  )
  const incomplete = createFlowHarness()
  incomplete.replyQueue.push([{ reason: { kind: 'interrupted' } }])
  await assert.rejects(
    () => createFlowRunner(incomplete)({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow() }),
    error => error.code === 'WORK_INCOMPLETE' && /interrupted/.test(error.message),
  )
}))

test('整条链共享 deadlineAt 预算，超时取消当前活跃 agent 并保持 WORK_TIMEOUT', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-work-runner-timeout-'))
  try {
    const workspaceDir = join(dir, 'workspace')
    const deliverablesDir = join(workspaceDir, 'deliverables')
    await mkdir(deliverablesDir, { recursive: true })
    const harness = createFlowHarness()
    harness.replyQueue.push([{ hang: true }])
    const runner = createFlowRunner(harness)
    const deadlineAt = new Date(Date.now() + 800).toISOString()
    await assert.rejects(
      () => runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow: rootFlow(), deadlineAt }),
      error => error.code === 'WORK_TIMEOUT' && /超过截止时间/.test(error.message),
    )
    assert.ok(harness.agents[0].cancelCount >= 1)
    assert.equal(harness.agents[0].disposed, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('节点提示包含节点名称、任务、结论列表、工具用法、插件简报与本地安全约束', () => {
  const node = { name: '检查节点', task: '检查登录逻辑', outcomes: [{ label: '通过', next: null, newSession: false }, { label: '失败', next: null, newSession: true }] }
  const prompt = buildFlowNodePrompt(node, {
    work: { title: 't', description: '任务描述', workspaceDir: 'C:\\w', deliverablesDir: 'C:\\w\\deliverables' },
    resources: [{ name: '风控仓库', kind: 'git', locator: 'http://git.example/risk.git' }],
    isFirst: true,
  })
  assert.match(prompt, /检查节点/)
  assert.match(prompt, /检查登录逻辑/)
  assert.match(prompt, /任务描述：任务描述/)
  assert.match(prompt, /通过/)
  assert.match(prompt, /失败/)
  assert.ok(prompt.includes(FLOW_TOOL_NAME))
  assert.match(prompt, /conclusion/)
  assert.match(prompt, /http:\/\/git\.example\/risk\.git/)
  assert.match(prompt, /不要 push 到远端/)
  assert.match(prompt, /## dev-worker-mesh 插件简报/)
  assert.match(prompt, /CANNOT_COMPLETE: 原因/)
  const followupPrompt = buildFlowNodePrompt(node, { work: { workspaceDir: 'C:\\w', deliverablesDir: 'C:\\w\\deliverables' }, isFirst: false, triggerLabel: '通过' })
  assert.match(followupPrompt, /由上一节点的结论「通过」触发/)
  assert.equal(followupPrompt.includes('任务描述'), false)
  const emptyPrompt = buildFlowNodePrompt({ name: 'n', task: 't', outcomes: [] }, { work: {} })
  assert.match(emptyPrompt, /当前节点没有可选结论/)
})

test('flow 节点提示注入简报与任务工作流匹配信息', () => {
  const node = { name: '打包节点', task: '打包客户端', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const prompt = buildFlowNodePrompt(node, {
    work: { title: 't', description: 'd', workspaceDir: 'C:\\w', deliverablesDir: 'C:\\w\\deliverables', workflowMatched: true, matchedWorkflowId: 'wf-flow', matchedWorkflowName: '发布流程' },
    isFirst: true,
    localContext: flowSampleContext,
  })
  assert.match(prompt, /## dev-worker-mesh 插件简报/)
  assert.match(prompt, /平台 linux，架构 x64，内核 6\.5\.0，主机名 FLOW-01/)
  assert.match(prompt, /- 源码 \[local\] 允许动作上限：读取（read）；自检已证明动作：读取（read）；自检通过/)
  assert.match(prompt, /本机（当前执行节点）的适配推断已匹配到已发布工作流「发布流程」（wf-flow）（workflowMatched=true）/)
  assert.match(prompt, /首要任务不是探索/)
  assert.match(prompt, /不要自行调用工具转发、广播任务或连接其他节点/)
  assert.equal(prompt.includes('当前节点系统：'), false)
})

test('flow runner 每次运行获取一次本机快照并注入每个节点提示', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([
    { text: '第一节点回答', toolCalls: [{ args: { conclusion: '继续' } }] },
    { text: '第二节点回答' },
  ])
  let providerCalls = 0
  const runner = createFlowRunner(harness, {
    localContextProvider: async () => { providerCalls++; return flowSampleContext },
  })
  await runner({ title: '流程任务', description: '任务描述', workspaceDir, deliverablesDir, flow: rootFlow() })
  assert.equal(providerCalls, 1)
  assert.equal(harness.agents[0].prompts.length, 2)
  for (const prompt of harness.agents[0].prompts) {
    assert.match(prompt, /## dev-worker-mesh 插件简报/)
    assert.match(prompt, /平台 linux，架构 x64，内核 6\.5\.0，主机名 FLOW-01/)
  }
}))

test('首轮 agent 创建期间超时：以 WORK_TIMEOUT 拒绝，超时后创建的 agent 无 followup 且句柄被释放', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.createDelays = [1300]
  const runner = createFlowRunner(harness)
  const deadlineAt = new Date(Date.now() + 800).toISOString()
  await assert.rejects(
    () => runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, deadlineAt }),
    error => error.code === 'WORK_TIMEOUT' && /超过截止时间/.test(error.message),
  )
  assert.ok(await waitFor(() => harness.agents.length === 1 && harness.agents[0].disposed))
  assert.equal(harness.agents[0].prompts.length, 0)
}))

test('独立 newSession 转移创建期间超时：超时后创建的 agent 无 followup、无工具注册且句柄被释放', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.createDelays = [0, 1300]
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '换会话', next: { name: '新会话节点', task: '新会话节点任务', outcomes: [] }, newSession: true }],
  }
  harness.replyQueue.push([{ text: '第一节点回答', toolCalls: [{ args: { conclusion: '换会话' } }] }])
  const runner = createFlowRunner(harness)
  const deadlineAt = new Date(Date.now() + 800).toISOString()
  await assert.rejects(
    () => runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow, deadlineAt }),
    error => error.code === 'WORK_TIMEOUT' && /超过截止时间/.test(error.message),
  )
  assert.equal(harness.agents[0].disposed, true)
  assert.ok(await waitFor(() => harness.agents.length === 2 && harness.agents[1].disposed))
  assert.equal(harness.agents[1].prompts.length, 0)
  assert.equal(harness.registrations.length, 1)
}))

test('同 session 两回合之间超时：不再发起第二回合', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.flushDelayMs = 1200
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '继续', next: { name: '第二节点', task: '第二节点任务', outcomes: [] }, newSession: false }],
  }
  harness.replyQueue.push([
    { text: '第一节点回答', toolCalls: [{ args: { conclusion: '继续' } }] },
    { text: '第二节点回答' },
  ])
  const runner = createFlowRunner(harness)
  const deadlineAt = new Date(Date.now() + 800).toISOString()
  await assert.rejects(
    () => runner({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow, deadlineAt }),
    error => error.code === 'WORK_TIMEOUT' && /超过截止时间/.test(error.message),
  )
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 1)
  await settle(600)
  assert.equal(harness.agents[0].prompts.length, 1)
  assert.ok(await waitFor(() => harness.agents[0].disposed))
}))

test('flow 路径 agent 缺少 tools.register：以 WORK_RUNNER_UNAVAILABLE 拒绝并释放句柄，不继续执行', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.toolMode = 'missing'
  harness.replyQueue.push([{ text: '第一节点回答' }])
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '继续', next: { name: '第二节点', task: '第二节点任务', outcomes: [] }, newSession: false }],
  }
  await assert.rejects(
    () => createFlowRunner(harness)({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow }),
    error => error.code === 'WORK_RUNNER_UNAVAILABLE' && error.message.includes(FLOW_TOOL_NAME),
  )
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 0)
  assert.equal(harness.agents[0].disposed, true)
  assert.equal(harness.registrations.length, 0)
}))

test('flow 路径 tools.register 抛错：以 WORK_RUNNER_UNAVAILABLE 拒绝并释放句柄，不继续执行', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.toolMode = 'throws'
  harness.replyQueue.push([{ text: '第一节点回答' }])
  const flow = {
    name: '根节点',
    task: '根任务',
    outcomes: [{ label: '继续', next: { name: '第二节点', task: '第二节点任务', outcomes: [] }, newSession: false }],
  }
  await assert.rejects(
    () => createFlowRunner(harness)({ title: 't', description: 'd', workspaceDir, deliverablesDir, flow }),
    error => error.code === 'WORK_RUNNER_UNAVAILABLE' && /工具注册被策略拒绝/.test(error.message),
  )
  assert.equal(harness.agents.length, 1)
  assert.equal(harness.agents[0].prompts.length, 0)
  assert.equal(harness.agents[0].disposed, true)
  assert.equal(harness.registrations.length, 0)
}))

test('flow 节点提示按 schedulingGuidance 三档注入或不注入调度许可段落', () => {
  const node = { name: '打包节点', task: '打包客户端', outcomes: [{ label: '完成', next: null, newSession: false }] }
  const work = { title: 't', description: 'd', workspaceDir: 'C:\\w', deliverablesDir: 'C:\\w\\deliverables' }
  const declared = buildFlowNodePrompt(node, { work: { ...work, schedulingGuidance: 'declared' }, isFirst: true, localContext: flowSampleContext })
  assert.match(declared, /调度许可（仅声明）：/)
  assert.match(declared, /不检索或读取长期记忆、其他 session、其他项目或用户目录/)
  assert.match(declared, /只是能力说明，不是本任务的许可/)
  assert.match(declared, /必须让子代理同样遵守/)
  assert.equal(declared.includes('调度许可（自动推断）：'), false)
  const inferred = buildFlowNodePrompt(node, { work: { ...work, schedulingGuidance: 'inferred' }, isFirst: true, localContext: flowSampleContext })
  assert.match(inferred, /调度许可（自动推断）：/)
  assert.equal(inferred.includes('调度许可（仅声明）：'), false)
  const missing = buildFlowNodePrompt(node, { work, isFirst: true, localContext: flowSampleContext })
  assert.match(missing, /调度许可（自动推断）：/)
  assert.equal(missing.includes('调度许可（仅声明）：'), false)
  const global = buildFlowNodePrompt(node, { work: { ...work, schedulingGuidance: 'global' }, isFirst: true, localContext: flowSampleContext })
  assert.equal(global.includes('调度许可（仅声明）：'), false)
  assert.equal(global.includes('调度许可（自动推断）：'), false)
  assert.match(global, /CANNOT_COMPLETE: 原因/)
  assert.match(global, /不要自行调用工具转发、广播任务或连接其他节点/)
  assert.match(global, /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
})

test('flow runner 把 work.schedulingGuidance 注入每个节点提示', () => withTempTaskDirs(async ({ workspaceDir, deliverablesDir }) => {
  const harness = createFlowHarness()
  harness.replyQueue.push([
    { text: '第一节点回答', toolCalls: [{ args: { conclusion: '继续' } }] },
    { text: '第二节点回答' },
  ])
  const runner = createFlowRunner(harness)
  await runner({ title: '流程任务', description: '任务描述', workspaceDir, deliverablesDir, flow: rootFlow(), schedulingGuidance: 'declared' })
  assert.equal(harness.agents[0].prompts.length, 2)
  for (const prompt of harness.agents[0].prompts) {
    assert.match(prompt, /调度许可（仅声明）：/)
    assert.equal(prompt.includes('调度许可（自动推断）：'), false)
  }
}))
