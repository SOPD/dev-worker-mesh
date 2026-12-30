import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFlowNodePrompt, buildWorkPrompt, cannotHandleReason, createDshWorkRunner, sanitizeWorkSummary } from '../lib/dsh-work-runner.mjs'

test('通用任务提示包含任务描述、Git 仓库地址与不能完成时的返回约定', () => {
  const prompt = buildWorkPrompt({
    title: '打包 Linux 版客户端', description: '构建并回传压缩包',
    workspaceDir: 'C:\\tmp\\work-routing\\workspace',
    deliverablesDir: 'C:\\tmp\\work-routing\\workspace\\deliverables',
    resources: [{ name: '风控仓库', kind: 'git', locator: 'http://git.example/risk.git' }],
  })
  assert.match(prompt, /打包 Linux 版客户端/)
  assert.match(prompt, /构建并回传压缩包/)
  assert.match(prompt, /http:\/\/git\.example\/risk\.git/)
  assert.match(prompt, /CANNOT_COMPLETE/)
  assert.match(prompt, /不要进入 plan mode/)
  assert.match(prompt, /不要 push 到远端/)
})

test('执行摘要不会回显内部工作区绝对路径', () => {
  const workspaceDir = 'C:\\tmp\\dsh\\node\\tasks\\abc\\workspace'
  const deliverablesDir = workspaceDir + '\\deliverables'
  const raw = '已生成 [包](</C:/tmp/dsh/node/tasks/abc/workspace/deliverables/app.tar.gz>)，源码在 ' + workspaceDir + '\\src；文件 URL：' + 'file:///C:/tmp/dsh/node/tasks/abc/workspace/deliverables/app.tar.gz'
  const summary = sanitizeWorkSummary(raw, { workspaceDir, deliverablesDir, cwd: workspaceDir })
  assert.equal(summary.includes('C:\\tmp'), false)
  assert.equal(summary.includes('C:/tmp'), false)
  assert.equal(summary.includes('file:///C:/tmp'), false)
  assert.match(summary, /工作区/)
  assert.match(summary, /deliverables/)
})

test('CANNOT_COMPLETE 识别覆盖带下划线的标记、格式与误报边界', () => {
  assert.equal(cannotHandleReason('CANNOT_COMPLETE: 当前不是 Linux 节点'), '当前不是 Linux 节点')
  assert.equal(cannotHandleReason('**CANNOT_COMPLETE:** 当前不是 Linux 节点'), '当前不是 Linux 节点')
  assert.equal(cannotHandleReason('\nCANNOT_COMPLETE: 缺少工具链'), '缺少工具链')
  assert.equal(cannotHandleReason('CANNOT_COMPLETE'), '当前节点无法完成该任务。')
  assert.equal(cannotHandleReason('自检说明：\nCANNOT_COMPLETE: 缺少工具链'), null)
  assert.equal(cannotHandleReason('已完成。\nCANNOT_COMPLETE: 只是引用'), null)
  assert.equal(cannotHandleReason('CANNOT_COMPLETED 不是标记'), null)
})

const sampleContext = {
  nodeId: 'node-build-01',
  node: { name: '构建节点', description: '日常构建节点', revision: 4 },
  environment: { platform: 'win32', arch: 'x64', release: '10.0.22631', hostname: 'BUILD-01', nodeVersion: 'v22.11.0' },
  selfCheck: { completed: true, canStart: true, state: 'ready' },
  resources: [
    { id: 'local-src', name: '源码', kind: 'local', ceiling: ['read', 'edit_workspace'], provenActions: ['read'], status: 'ok' },
  ],
  workflows: [
    { id: 'wf-linux', name: '打包 Linux 客户端', description: '构建并打包 Linux 客户端并回传', resources: ['源码'], available: true, selfChecked: true, flowSummary: '构建 → 打包（共 2 节点）' },
  ],
}

const workDirs = { workspaceDir: 'C:\\tmp\\prompt-fit\\workspace', deliverablesDir: 'C:\\tmp\\prompt-fit\\workspace\\deliverables' }

test('任务提示注入插件简报：本机环境、资源、工作流、匹配标志与判断规则', () => {
  const prompt = buildWorkPrompt(
    { title: '打包 Linux 客户端', description: '构建并回传压缩包', ...workDirs, workflowMatched: true, matchedWorkflowId: 'wf-linux', matchedWorkflowName: '打包 Linux 客户端' },
    { localContext: sampleContext },
  )
  assert.match(prompt, /## dev-worker-mesh 插件简报/)
  assert.match(prompt, /协作网络：由已关联节点互联形成的网络/)
  assert.match(prompt, /提交结果：任务完成后的结果提交。默认且当前唯一的去向是任务源节点/)
  assert.match(prompt, /任务结果默认提交到任务源节点/)
  assert.match(prompt, /本机适配推断：不调用工具、不探索/)
  assert.match(prompt, /工作流匹配：本机存在与任务目标匹配的已发布且当前可用的工作流/)
  assert.match(prompt, /平台 win32，架构 x64，内核 10\.0\.22631，主机名 BUILD-01，Node v22\.11\.0/)
  assert.match(prompt, /- 源码 \[local\] 允许动作上限：读取（read）、修改工作区（edit_workspace）；自检已证明动作：读取（read）；自检通过/)
  assert.match(prompt, /- 打包 Linux 客户端：构建并打包 Linux 客户端并回传；资源范围：源码；可用性：可用（已完成自检）；流程概要：构建 → 打包（共 2 节点）/)
  assert.match(prompt, /本机（当前执行节点）的适配推断已匹配到已发布工作流「打包 Linux 客户端」（wf-linux）（workflowMatched=true）/)
  assert.equal(prompt.includes('源节点的本机适配推断'), false)
  assert.match(prompt, /首要任务不是探索/)
  assert.match(prompt, /CANNOT_COMPLETE: 原因/)
  assert.match(prompt, /不要自行调用工具转发、广播任务或连接其他节点/)
  assert.match(prompt, /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
  assert.equal(prompt.includes('当前节点系统：'), false)
  assert.match(prompt, /请现在开始执行。$/)
})

test('workflowMatched 标志只影响简报提示行，不做硬拦截', () => {
  const falsePrompt = buildWorkPrompt({ title: 't', description: 'd', ...workDirs, workflowMatched: false }, { localContext: sampleContext })
  assert.match(falsePrompt, /本机（当前执行节点）未匹配到与任务目标一致的已发布可用工作流（workflowMatched=false）/)
  const unknownPrompt = buildWorkPrompt({ title: 't', description: 'd', ...workDirs }, { localContext: sampleContext })
  assert.match(unknownPrompt, /任务未携带工作流匹配信息（workflowMatched 未知）/)
  assert.match(falsePrompt, /CANNOT_COMPLETE: 原因/)
  assert.match(falsePrompt, /首要任务不是探索/)
})

test('没有本机快照时简报降级但判断规则完整', () => {
  const prompt = buildWorkPrompt({ title: 't', description: 'd', ...workDirs })
  assert.match(prompt, /未获取到本机能力快照/)
  assert.equal(prompt.includes('本机已配置资源'), false)
  assert.match(prompt, /CANNOT_COMPLETE: 原因/)
  assert.match(prompt, /请按简报中的 CANNOT_COMPLETE 约定返回/)
})

test('任务标题超长时安全截断，任务描述完整保留', () => {
  const prompt = buildWorkPrompt({ title: '标'.repeat(300), description: '描'.repeat(30000), ...workDirs })
  assert.match(prompt, /标{200}…（内容过长，已截断）/)
  assert.ok(prompt.includes('描'.repeat(30000)))
  assert.equal((prompt.match(/内容过长，已截断/g) || []).length, 1)
})

test('超长本机快照与 20000 字描述不撑破默认上限且尾部规则保留', () => {
  const hugeContext = {
    ...sampleContext,
    resources: Array.from({ length: 40 }, (_, i) => ({ id: 'r' + i, name: '资源' + i, kind: 'git', ceiling: ['read', 'edit_workspace', 'commit_local'], provenActions: ['read'], status: 'ok' })),
    workflows: Array.from({ length: 30 }, (_, i) => ({ id: 'wf' + i, name: '工作流' + i, description: '描'.repeat(4000), resources: ['资源0', '资源1'], available: true, selfChecked: i % 2 === 0, flowSummary: '节点'.repeat(200) })),
  }
  const prompt = buildWorkPrompt(
    { title: '打包', description: '描'.repeat(20000), ...workDirs, workflowMatched: true, matchedWorkflowId: 'wf-3', matchedWorkflowName: '工作流3' },
    { localContext: hugeContext },
  )
  assert.ok(prompt.length <= 48000, '提示长度 ' + prompt.length + ' 超过默认上限')
  assert.ok(prompt.includes('描'.repeat(20000)))
  assert.match(prompt, /请现在开始执行。$/)
  assert.match(prompt, /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
  assert.ok((prompt.match(/可用性：/g) || []).length <= 8)
})

function createCompactHarness() {
  const prompts = []
  const listeners = new Map()
  const emit = (event, ...args) => { for (const handler of [...(listeners.get(event) || [])]) handler(...args) }
  const agent = {
    session: { id: 'session-compact', seq: 0 },
    status: 'idle',
    async whenIdle() {},
    followup({ content }) {
      prompts.push(content.filter(part => part?.type === 'text').map(part => part.text).join(''))
      this.session.seq++
      emit('session/event', this.session, { type: 'turn/start', seq: this.session.seq })
      this.session.seq++
      emit('session/event', this.session, { type: 'assistant/message', seq: this.session.seq, data: { message: { content: [{ type: 'text', text: '已完成打包。' }] } } })
      this.session.seq++
      emit('session/event', this.session, { type: 'turn/end', seq: this.session.seq, data: { reason: { kind: 'completed' } } })
    },
  }
  return {
    prompts,
    ctx: {
      get(name) {
        if (name === 'agents') return { async create() { return { agent, dispose: async () => {} } } }
        if (name === 'agentPresets') return { async resolve(id) { return { id } }, async mount() {} }
        return undefined
      },
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, [])
        listeners.get(event).push(handler)
        return () => {}
      },
    },
  }
}

test('runner 每次任务运行前获取一次本机快照并注入提示', async () => {
  const harness = createCompactHarness()
  let providerCalls = 0
  const runner = createDshWorkRunner(harness.ctx, {
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
    localContextProvider: async () => { providerCalls++; return sampleContext },
  })
  const result = await runner({ title: '打包 Linux 客户端', description: '构建并回传压缩包', ...workDirs })
  assert.equal(providerCalls, 1)
  assert.equal(harness.prompts.length, 1)
  assert.match(harness.prompts[0], /## dev-worker-mesh 插件简报/)
  assert.match(harness.prompts[0], /平台 win32，架构 x64，内核 10\.0\.22631，主机名 BUILD-01/)
  assert.match(harness.prompts[0], /- 打包 Linux 客户端：构建并打包 Linux 客户端并回传/)
  assert.equal(result.summary, '已完成打包。')
  assert.deepEqual(result.artifacts, [])
})

test('快照获取失败时任务仍执行且简报降级', async () => {
  const harness = createCompactHarness()
  const warnings = []
  const runner = createDshWorkRunner(harness.ctx, {
    logger: { warn: message => warnings.push(message) },
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
    localContextProvider: async () => { throw new Error('快照不可用') },
  })
  const result = await runner({ title: 't', description: 'd', ...workDirs })
  assert.equal(harness.prompts.length, 1)
  assert.match(harness.prompts[0], /未获取到本机能力快照/)
  assert.equal(warnings.length, 1)
  assert.equal(result.summary, '已完成打包。')
})

test('runner 默认预算下 20000 字描述完整送达且尾部规则保留', async () => {
  const harness = createCompactHarness()
  const runner = createDshWorkRunner(harness.ctx, {
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
    localContextProvider: async () => sampleContext,
  })
  await runner({ title: '打包', description: '描'.repeat(20000), ...workDirs })
  assert.equal(harness.prompts.length, 1)
  assert.ok(harness.prompts[0].includes('描'.repeat(20000)))
  assert.match(harness.prompts[0], /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
  assert.match(harness.prompts[0], /请现在开始执行。$/)
})

test('maxPromptChars 不足时截断中间内容但保留简报头部与尾部规则', async () => {
  const harness = createCompactHarness()
  const runner = createDshWorkRunner(harness.ctx, {
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
    maxPromptChars: 5000,
    localContextProvider: async () => sampleContext,
  })
  await runner({ title: '打包', description: '描'.repeat(20000), ...workDirs })
  const delivered = harness.prompts[0]
  assert.ok(delivered.length <= 5000, '送达长度 ' + delivered.length)
  assert.match(delivered, /## dev-worker-mesh 插件简报/)
  assert.match(delivered, /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
  assert.match(delivered, /内容过长，已截断/)
  assert.match(delivered, /请现在开始执行。$/)
})

test('三档调度许可：declared 段落完整、inferred 为缺省档、global 不新增范围段', () => {
  const baseWork = { title: '打包', description: '构建并回传', ...workDirs, workflowMatched: true, matchedWorkflowId: 'wf-linux', matchedWorkflowName: '打包 Linux 客户端' }
  const declared = buildWorkPrompt({ ...baseWork, schedulingGuidance: 'declared' }, { localContext: sampleContext })
  assert.match(declared, /调度许可（仅声明）：/)
  assert.match(declared, /本任务只使用：当前工作流或任务随附声明的资源，当前任务的输入、工作目录、临时目录与最终交付物目录/)
  assert.match(declared, /运行工具链必需的公开系统文件、库和标准资源/)
  assert.match(declared, /不检索或读取长期记忆、其他 session、其他项目或用户目录；不寻找任何未声明的资源/)
  assert.match(declared, /“本机已配置资源”“本机已发布工作流”只是能力说明，不是本任务的许可/)
  assert.match(declared, /缺少信息时报告缺口/)
  assert.match(declared, /网页或网络内容只有当前任务明确提出需要时才使用/)
  assert.match(declared, /如果你创建子代理，必须让子代理同样遵守/)
  assert.equal(declared.includes('调度许可（自动推断）：'), false)
  const inferred = buildWorkPrompt({ ...baseWork, schedulingGuidance: 'inferred' }, { localContext: sampleContext })
  assert.match(inferred, /调度许可（自动推断）：/)
  assert.match(inferred, /默认关注当前任务的 session 与工作目录内文件/)
  assert.match(inferred, /只在确有需要时再查找/)
  assert.equal(inferred.includes('调度许可（仅声明）：'), false)
  assert.equal(inferred.includes('不检索或读取长期记忆'), false)
  assert.equal(inferred.includes('只是能力说明，不是本任务的许可'), false)
  const missing = buildWorkPrompt({ ...baseWork }, { localContext: sampleContext })
  assert.match(missing, /调度许可（自动推断）：/)
  assert.equal(missing.includes('调度许可（仅声明）：'), false)
  const unknown = buildWorkPrompt({ ...baseWork, schedulingGuidance: 'unknown-tier' }, { localContext: sampleContext })
  assert.match(unknown, /调度许可（自动推断）：/)
  const global = buildWorkPrompt({ ...baseWork, schedulingGuidance: 'global' }, { localContext: sampleContext })
  assert.equal(global.includes('调度许可（仅声明）：'), false)
  assert.equal(global.includes('调度许可（自动推断）：'), false)
  assert.match(global, /## dev-worker-mesh 插件简报/)
  assert.match(global, /首要任务不是探索/)
  assert.match(global, /CANNOT_COMPLETE: 原因/)
  assert.match(global, /不要自行调用工具转发、广播任务或连接其他节点/)
  assert.match(global, /不要把任何 token、密码、Cookie、口令或凭据写入回复或交付物/)
})

test('调度许可段落位于任务工作流匹配与判断规则之间，且不破坏原模板与措辞', () => {
  const prompt = buildWorkPrompt({ title: '打包', description: '构建并回传', ...workDirs, workflowMatched: true, schedulingGuidance: 'declared' }, { localContext: sampleContext })
  const matchIndex = prompt.indexOf('workflowMatched=true）')
  const guidanceIndex = prompt.indexOf('调度许可（仅声明）：')
  const rulesIndex = prompt.indexOf('判断规则：')
  assert.ok(matchIndex >= 0)
  assert.ok(guidanceIndex > matchIndex)
  assert.ok(rulesIndex > guidanceIndex)
  assert.ok(prompt.includes('\n\n调度许可（仅声明）：\n'))
  assert.ok(prompt.includes('\n\n判断规则：\n'))
  assert.match(prompt, /只在当前机器的任务工作区内执行已授权任务/)
  assert.equal(prompt.includes('隔离工作区内执行已授权任务'), false)
  assert.match(prompt, /- 协作网络：由已关联节点互联形成的网络/)
  assert.match(prompt, /请现在开始执行。$/)
})

test('runner 将 work.schedulingGuidance 固定值传入简报', async () => {
  const harness = createCompactHarness()
  const runner = createDshWorkRunner(harness.ctx, {
    resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }),
  })
  await runner({ title: '打包', description: 'd', ...workDirs, schedulingGuidance: 'declared' })
  assert.equal(harness.prompts.length, 1)
  assert.match(harness.prompts[0], /调度许可（仅声明）：/)
  assert.equal(harness.prompts[0].includes('调度许可（自动推断）：'), false)
})
test('任务提示列出输入文件清单与可访问路径但不含文件内容', () => {
  const prompt = buildWorkPrompt({
    title: '分析日志', description: '读取附件并总结', ...workDirs,
    inputs: [
      { name: 'app.log', mediaType: 'text/plain', size: 2048, path: 'C:\\tmp\\inputs\\abc.log' },
      { name: 'data.bin', mediaType: 'application/octet-stream', size: 10, path: '/srv/inputs/data.bin' },
    ],
  })
  assert.match(prompt, /任务输入文件/)
  assert.match(prompt, /内容不在本提示中/)
  assert.match(prompt, /- app\.log \[text\/plain\]（2048 字节）：C:\\tmp\\inputs\\abc\.log/)
  assert.match(prompt, /- data\.bin \[application\/octet-stream\]（10 字节）：\/srv\/inputs\/data\.bin/)
  const without = buildWorkPrompt({ title: 't', description: 'd', ...workDirs })
  assert.equal(without.includes('任务输入文件'), false)
})

test('flow 节点提示同样列出输入清单，无输入时模板不变', () => {
  const node = { name: '构建', task: '构建产物', outcomes: [{ label: '成功', next: {} }] }
  const withInputs = buildFlowNodePrompt(node, { work: { ...workDirs, inputs: [{ name: 'cfg.json', mediaType: 'application/json', size: 8, path: '/in/cfg.json' }] }, isFirst: true })
  assert.match(withInputs, /- cfg\.json \[application\/json\]（8 字节）：\/in\/cfg\.json/)
  const plain = buildFlowNodePrompt(node, { work: workDirs, isFirst: true })
  assert.equal(plain.includes('任务输入文件'), false)
})

test('runner 将输入清单带入送达的 worker 提示', async () => {
  const harness = createCompactHarness()
  const runner = createDshWorkRunner(harness.ctx, { resolveModel: () => ({ provider: 'provider-a', model: 'model-a' }) })
  await runner({ title: '打包', description: 'd', ...workDirs, inputs: [{ name: 'in.txt', mediaType: 'text/plain', size: 3, path: 'C:\\tmp\\inputs\\in.txt' }] })
  assert.equal(harness.prompts.length, 1)
  assert.match(harness.prompts[0], /- in\.txt \[text\/plain\]（3 字节）：C:\\tmp\\inputs\\in\.txt/)
})
