import test from 'node:test'
import assert from 'node:assert/strict'
import { createDshFitAssessor } from '../lib/dsh-fit-assessor.mjs'

function createFakeLlm(options = {}) {
  const llm = {
    calls: [],
    async *stream(params) {
      llm.calls.push(params)
      if (options.error) throw options.error
      const text = options.text ?? '{"verdict":"forward","workflowMatched":false,"matchedWorkflowId":null,"matchedWorkflowName":null,"reason":"无匹配工作流"}'
      for (let i = 0; i < text.length; i += 7) yield { type: 'text-delta', text: text.slice(i, i + 7) }
      if (!options.noFinish) yield { type: 'finish', reason: options.finishReason ?? { kind: 'completed' } }
    },
  }
  return llm
}

function createCtx(llm) {
  return { get: name => (name === 'llm' ? llm : undefined) }
}

const sampleLocal = {
  nodeId: 'node-1',
  node: { name: '构建节点', description: '', revision: 3 },
  environment: { platform: 'win32', arch: 'x64', release: '10.0', hostname: 'BUILD-01', nodeVersion: 'v22.0.0' },
  selfCheck: { completed: true, canStart: true, state: 'ready' },
  resources: [{ id: 'local-src', name: '源码', kind: 'local', ceiling: ['read'], provenActions: ['read'], status: 'ok' }],
  workflows: [{ id: 'wf-1', name: '打包 Linux 客户端', description: '构建并打包', resources: ['源码'], available: true, selfChecked: true, flowSummary: '构建 → 打包（共 2 节点）' }],
}

function createAssessor(options = {}) {
  const llm = options.llm || createFakeLlm()
  const assessor = createDshFitAssessor(createCtx(llm), {
    logger: options.logger,
    resolveModel: options.resolveModel === undefined ? () => ({ provider: 'p', model: 'm' }) : options.resolveModel,
    localContextProvider: options.localContextProvider === undefined ? (async () => sampleLocal) : options.localContextProvider,
  })
  return { assessor, llm }
}

const taskInput = { taskId: 'task-1', title: '打包 Linux 客户端', description: '构建并回传压缩包', workflow: 'work' }

test('适配推断是一次无工具单轮调用，system 含术语与输出约束，user 为任务加本机快照 JSON', async () => {
  const { assessor, llm } = createAssessor()
  const result = await assessor(taskInput)
  assert.equal(llm.calls.length, 1)
  const call = llm.calls[0]
  assert.equal(call.provider, 'p')
  assert.equal(call.model, 'm')
  assert.equal(call.maxTokens, 400)
  assert.equal(call.purpose, 'dev-worker-fit-assessment')
  assert.ok(call.signal instanceof AbortSignal)
  assert.equal('tools' in call, false)
  assert.equal(call.messages.length, 1)
  assert.equal(call.messages[0].role, 'user')
  const user = JSON.parse(call.messages[0].content[0].text)
  assert.equal(user.task.title, '打包 Linux 客户端')
  assert.equal(user.task.description, '构建并回传压缩包')
  assert.equal(user.task.workflow, 'work')
  assert.deepEqual(user.local, sampleLocal)
  assert.match(call.system, /本机适配推断/)
  assert.match(call.system, /协作网络/)
  assert.match(call.system, /提交结果/)
  assert.match(call.system, /工作流匹配/)
  assert.match(call.system, /只输出一个 JSON 对象/)
  assert.match(call.system, /不要探索/)
  assert.match(call.system, /无工具、无 agent 的单轮判断/)
  assert.deepEqual(result, { verdict: 'forward', workflowMatched: false, matchedWorkflowId: null, matchedWorkflowName: null, reason: '无匹配工作流' })
})

test('解析包裹在说明文字中的 local 结果并截断匹配字段与理由', async () => {
  const longName = '名'.repeat(300)
  const longReason = '由'.repeat(600)
  const text = '判断如下：\n{"verdict":"local","workflowMatched":true,"matchedWorkflowId":"wf-1","matchedWorkflowName":"' + longName + '","reason":"' + longReason + '"}\n以上。'
  const { assessor } = createAssessor({ llm: createFakeLlm({ text }) })
  const result = await assessor(taskInput)
  assert.equal(result.verdict, 'local')
  assert.equal(result.workflowMatched, true)
  assert.equal(result.matchedWorkflowId, 'wf-1')
  assert.equal(result.matchedWorkflowName.length, 200)
  assert.equal(result.reason.length, 500)
})

test('forward 结果不携带匹配工作流字段', async () => {
  const text = '{"verdict":"forward","workflowMatched":false,"matchedWorkflowId":"wf-1","matchedWorkflowName":"打包","reason":"没有 Linux 工具链"}'
  const { assessor } = createAssessor({ llm: createFakeLlm({ text }) })
  const result = await assessor(taskInput)
  assert.deepEqual(result, { verdict: 'forward', workflowMatched: false, matchedWorkflowId: null, matchedWorkflowName: null, reason: '没有 Linux 工具链' })
})

test('非法文本、空响应、流错误、超时、错误结束、缺失结束与非法字段都抛 FIT_ASSESSMENT_FAILED', async () => {
  const cases = [
    { label: '非 JSON 文本', llm: createFakeLlm({ text: '我认为应该转发。' }) },
    { label: '空响应', llm: createFakeLlm({ text: '' }) },
    { label: '流抛出错误', llm: createFakeLlm({ error: new Error('网络中断') }) },
    { label: '超时', llm: createFakeLlm({ error: Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }) }) },
    { label: 'finish 为 error', llm: createFakeLlm({ finishReason: { kind: 'error', failure: { message: '模型中断' } } }) },
    { label: 'finish 为 aborted', llm: createFakeLlm({ finishReason: 'aborted' }) },
    { label: '没有 finish 块', llm: createFakeLlm({ noFinish: true }) },
    { label: '非法 verdict', llm: createFakeLlm({ text: '{"verdict":"maybe","workflowMatched":false}' }) },
    { label: 'workflowMatched 非布尔', llm: createFakeLlm({ text: '{"verdict":"local","workflowMatched":"yes"}' }) },
  ]
  for (const item of cases) {
    const { assessor } = createAssessor({ llm: item.llm })
    await assert.rejects(() => assessor(taskInput), error => error.code === 'FIT_ASSESSMENT_FAILED', item.label)
  }
})

test('本机快照获取失败时不调用模型', async () => {
  const warnings = []
  const { assessor, llm } = createAssessor({
    logger: { warn: message => warnings.push(message) },
    localContextProvider: async () => { throw new Error('配置读取失败') },
  })
  await assert.rejects(() => assessor(taskInput), error => error.code === 'FIT_ASSESSMENT_FAILED' && /本机能力快照/.test(error.message))
  assert.equal(llm.calls.length, 0)
  assert.equal(warnings.length, 1)
})

test('没有可用模型时不调用模型', async () => {
  const { assessor, llm } = createAssessor({ resolveModel: () => null })
  await assert.rejects(() => assessor(taskInput), error => error.code === 'FIT_ASSESSMENT_FAILED' && /模型/.test(error.message))
  assert.equal(llm.calls.length, 0)
})

test('适配推断完整保留 20000 字描述及其末尾的目标信息', async () => {
  const description = '描'.repeat(19994) + '末尾目标标记'
  const { assessor, llm } = createAssessor()
  await assessor({ ...taskInput, description })
  const user = JSON.parse(llm.calls[0].messages[0].content[0].text)
  assert.equal(user.task.description, description)
})

test('超长任务描述在 user 载荷中截断到 20000 字符', async () => {
  const { assessor, llm } = createAssessor()
  await assessor({ ...taskInput, description: '描'.repeat(30000) })
  const user = JSON.parse(llm.calls[0].messages[0].content[0].text)
  assert.equal(user.task.description.length, 20000)
})
