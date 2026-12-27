import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DWM_WORKSPACE_TITLE, createDwmWorkspaceManager, dwmWorkspaceDir } from '../lib/dwm-workspace.mjs'
import { createDshWorkRunner } from '../lib/dsh-work-runner.mjs'

function createLogger(sink = []) {
  return { warn: message => sink.push(String(message)), info: () => {}, error: () => {} }
}

function createFakeRegistry({ createError, attachError, hangAttach, log } = {}) {
  const registry = {
    calls: [],
    workspaces: [],
    async findByMainDirectory(p) {
      registry.calls.push(['findByMainDirectory', p])
      return registry.workspaces.filter(workspace => workspace.mainDirectory === p)
    },
    async delete(id) {
      registry.calls.push(['delete', id])
      const index = registry.workspaces.findIndex(workspace => workspace.id === id)
      if (index === -1) return false
      registry.workspaces.splice(index, 1)
      return true
    },
    async create(p, title) {
      registry.calls.push(['create', p, title])
      if (createError) throw createError
      const existing = registry.workspaces.find(workspace => workspace.mainDirectory === p)
      if (existing) return existing
      const workspace = {
        id: 'ws-' + (registry.workspaces.length + 1),
        title,
        mainDirectory: p,
        async attachSession(sessionId) {
          registry.calls.push(['attach', sessionId])
          log?.push('attach')
          if (hangAttach) return new Promise(() => {})
          if (attachError) throw attachError
        },
      }
      registry.workspaces.push(workspace)
      return workspace
    },
  }
  return registry
}

function createCtx(registry) {
  return { get: (name, _strict) => (name === 'workspaceRegistry' ? registry : undefined) }
}

function createRunnerHarness() {
  const state = { registry: undefined }
  const log = []
  const listeners = new Map()
  const session = { seq: 0 }
  const emit = (event, ...args) => { for (const handler of listeners.get(event) || []) handler(...args) }
  const agent = {
    session,
    status: 'idle',
    followup() {
      log.push('followup')
      queueMicrotask(() => {
        session.seq += 1
        emit('session/event', session, { type: 'turn/start', seq: session.seq })
        session.seq += 1
        emit('session/event', session, { type: 'assistant/message', seq: session.seq, data: { message: { content: [{ type: 'text', text: '任务完成。' }] } } })
        session.seq += 1
        emit('session/event', session, { type: 'turn/end', seq: session.seq, data: { reason: { kind: 'completed' } } })
      })
    },
    async whenIdle() { await new Promise(resolve => setTimeout(resolve, 0)) },
    cancel() {},
  }
  const ctx = {
    get(name) {
      if (name === 'agents') return {
        async create(options) {
          log.push('agents.create')
          const agentCtx = { get: key => (key === 'workingDirectory' ? { set: async (_agent, cwd) => { log.push('set-cwd:' + cwd) } } : undefined) }
          await options.setup?.(agentCtx, agent)
          return { agent, dispose: async () => { log.push('dispose') } }
        },
      }
      if (name === 'agentPresets') return { async resolve(id) { return { id } }, async mount() {} }
      if (name === 'workspaceRegistry') return state.registry
      return undefined
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(handler)
      return () => {}
    },
  }
  return { ctx, log, state }
}

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dwm-workspace-test-'))
  try { return await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

async function prepareTaskDirs(dir) {
  const workspaceDir = join(dir, 'tasks', 'task-1', 'workspace')
  const deliverablesDir = join(workspaceDir, 'deliverables')
  await mkdir(deliverablesDir, { recursive: true })
  await writeFile(join(deliverablesDir, 'out.txt'), 'ok')
  return { workspaceDir, deliverablesDir }
}

test('DWMWorkspace 在插件数据目录下自动创建：目录递归创建、标题固定、路径不依赖用户主目录硬编码', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry()
  const warnings = []
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger(warnings) })
  const workspace = await manager.ensure()
  const expectedDir = dwmWorkspaceDir(dshHome)
  assert.equal(expectedDir, join(dshHome, 'dsh-dev-worker-mesh', 'workspace'))
  assert.ok(workspace)
  assert.equal(workspace.title, DWM_WORKSPACE_TITLE)
  assert.equal(DWM_WORKSPACE_TITLE, 'DWMWorkspace')
  assert.ok((await stat(expectedDir)).isDirectory())
  const createCall = registry.calls.find(call => call[0] === 'create')
  assert.deepEqual(createCall, ['create', expectedDir, 'DWMWorkspace'])
  assert.deepEqual(warnings, [])
}))

test('重复 ensure 幂等：已有同目录工作区原样返回，不改名、不重复新建', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry()
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger() })
  const first = await manager.ensure()
  const second = await manager.ensure()
  assert.equal(second, first)
  assert.equal(registry.workspaces.length, 1)
  assert.equal(registry.workspaces[0].title, DWM_WORKSPACE_TITLE)
  assert.equal(registry.calls.filter(call => call[0] === 'create').length, 1)
}))

test('回归：registry 尚未 ACTIVE 时不提前创建；就绪回调后只创建一次并补归组早到会话', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry()
  let active = false
  let injectCallback
  let prematureCalls = 0
  const premature = {
    async create() {
      prematureCalls += 1
      throw new Error('registry 未就绪时不应被调用')
    },
  }
  const ctx = {
    get(name, strict) {
      if (name !== 'workspaceRegistry') return undefined
      if (strict === false) return premature
      return active ? registry : undefined
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['workspaceRegistry'])
      injectCallback = callback
      return {}
    },
  }
  const warnings = []
  const manager = createDwmWorkspaceManager(ctx, { dshHome, logger: createLogger(warnings) })
  assert.equal(await manager.ensure(), undefined)
  await manager.attach('session-early')
  assert.equal(prematureCalls, 0)
  assert.equal(registry.calls.length, 0)
  assert.deepEqual(warnings, [])
  active = true
  injectCallback()
  for (let attempt = 0; attempt < 100 && !registry.calls.some(call => call[0] === 'attach'); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await manager.ensure()
  assert.equal(registry.calls.filter(call => call[0] === 'create').length, 1)
  assert.equal(registry.workspaces.length, 1)
  assert.deepEqual(registry.calls.filter(call => call[0] === 'attach'), [['attach', 'session-early']])
  assert.deepEqual(warnings, [])
}))

test('已有同目录 DWMWorkspace 时复用，清理其余空重复项并保留非空项与无关工作区', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const targetDir = dwmWorkspaceDir(dshHome)
  const registry = createFakeRegistry()
  const other = {
    id: 'ws-other', title: '其他工作区', mainDirectory: targetDir, sessionIds: ['session-other'],
    async attachSession() {},
  }
  const emptyNewest = {
    id: 'ws-empty-newest', title: DWM_WORKSPACE_TITLE, mainDirectory: targetDir, sessionIds: [],
    async attachSession() {},
  }
  const used = {
    id: 'ws-used', title: DWM_WORKSPACE_TITLE, mainDirectory: targetDir, sessionIds: ['session-used'],
    async attachSession() {},
  }
  const emptyOlder = {
    id: 'ws-empty-older', title: DWM_WORKSPACE_TITLE, mainDirectory: targetDir, sessionIds: [],
    async attachSession() {},
  }
  registry.workspaces.push(other, emptyNewest, used, emptyOlder)
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger() })
  const workspace = await manager.ensure()
  assert.equal(workspace.id, 'ws-used')
  assert.deepEqual(registry.workspaces.map(entry => entry.id), ['ws-other', 'ws-used'])
  assert.equal(registry.calls.filter(call => call[0] === 'create').length, 0)
  assert.deepEqual(registry.calls.filter(call => call[0] === 'delete').map(call => call[1]), ['ws-empty-newest', 'ws-empty-older'])
}))

test('并发 ensure 共享同一次创建，不产生重复工作区', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry()
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger() })
  const results = await Promise.all([manager.ensure(), manager.ensure(), manager.ensure()])
  assert.equal(registry.calls.filter(call => call[0] === 'create').length, 1)
  assert.equal(registry.workspaces.length, 1)
  assert.ok(results.every(workspace => workspace === results[0]))
}))

test('无 workspaceRegistry（headless）时优雅降级：ensure 返回 undefined、attach 静默跳过并 warn', async () => {
  const warnings = []
  const manager = createDwmWorkspaceManager({ get: () => undefined }, { dshHome: 'X:\\ignored', logger: createLogger(warnings) })
  assert.equal(await manager.ensure(), undefined)
  await manager.attach('session-a')
  assert.ok(warnings.some(message => message.includes('workspaceRegistry')))
})

test('ensure 失败（目录创建或 registry.create 抛错）只 warn 不抛出，attach 不阻断', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry({ createError: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
  const warnings = []
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger(warnings) })
  assert.equal(await manager.ensure(), undefined)
  await manager.attach('session-a')
  assert.ok(warnings.some(message => message.includes('ENOENT')))
  assert.equal(registry.calls.filter(call => call[0] === 'attach').length, 0)
}))

test('attach 失败（如 WorkspaceSessionOwnedError）只 warn 不抛出，同一会话不重复处理', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry({ attachError: Object.assign(new Error('owned'), { name: 'WorkspaceSessionOwnedError' }) })
  const warnings = []
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger(warnings) })
  await manager.attach('session-a')
  await manager.attach('session-a')
  assert.equal(registry.calls.filter(call => call[0] === 'attach').length, 1)
  assert.ok(warnings.some(message => message.includes('owned')))
}))

test('防回归：registry 本身没有 attachSession，归组必须走 create 返回的 workspace 实例', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const registry = createFakeRegistry()
  assert.equal(typeof registry.attachSession, 'undefined')
  const warnings = []
  const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger(warnings) })
  const workspace = await manager.ensure()
  assert.equal(typeof workspace.attachSession, 'function')
  await manager.attach('session-a')
  assert.deepEqual(registry.calls.filter(call => call[0] === 'attach'), [['attach', 'session-a']])
  assert.deepEqual(warnings, [])
}))

test('attach 挂起时超时降级，不无限阻塞调用方', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dwm-workspace-timeout-'))
  try {
    const registry = createFakeRegistry({ hangAttach: true })
    const warnings = []
    const manager = createDwmWorkspaceManager(createCtx(registry), { dshHome, logger: createLogger(warnings), attachTimeoutMs: 30 })
    await manager.ensure()
    const started = Date.now()
    await manager.attach('session-a')
    assert.ok(Date.now() - started < 5000)
    assert.ok(warnings.length)
  } finally { await rm(dshHome, { recursive: true, force: true }) }
})

test('任务执行器在 agents.create 后、任务 prompt 前把会话归组到 DWMWorkspace，且执行 cwd 仍为隔离任务目录', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const { ctx, log, state } = createRunnerHarness()
  const registry = createFakeRegistry({ log })
  state.registry = registry
  const workspaceGroup = createDwmWorkspaceManager(ctx, { dshHome, logger: createLogger() })
  const runner = createDshWorkRunner(ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }), workspaceGroup })
  const { workspaceDir, deliverablesDir } = await prepareTaskDirs(dir)
  const result = await runner({ title: '打包', description: '构建并回传', workspaceDir, deliverablesDir })
  assert.match(result.summary, /任务完成/)
  const order = log.filter(entry => ['agents.create', 'attach', 'followup'].includes(entry))
  assert.deepEqual(order, ['agents.create', 'attach', 'followup'])
  const attachCall = registry.calls.find(call => call[0] === 'attach')
  assert.match(attachCall[1], /^session-/)
  const cwdEntries = log.filter(entry => entry.startsWith('set-cwd:'))
  assert.deepEqual(cwdEntries, ['set-cwd:' + workspaceDir])
  assert.notEqual(workspaceDir, dwmWorkspaceDir(dshHome))
  assert.ok((await stat(dwmWorkspaceDir(dshHome))).isDirectory())
}))

test('ensure 或 attach 失败不阻断任务执行，任务结果不受影响', () => withTempDir(async dir => {
  const dshHome = join(dir, '.dsh')
  const warnings = []
  const { ctx, log, state } = createRunnerHarness()
  const registry = createFakeRegistry({ attachError: new Error('WorkspaceSessionOwnedError: session owned'), log })
  state.registry = registry
  const workspaceGroup = createDwmWorkspaceManager(ctx, { dshHome, logger: createLogger(warnings) })
  const runner = createDshWorkRunner(ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }), workspaceGroup })
  const { workspaceDir, deliverablesDir } = await prepareTaskDirs(dir)
  const result = await runner({ title: '打包', description: '构建并回传', workspaceDir, deliverablesDir })
  assert.match(result.summary, /任务完成/)
  assert.ok(log.includes('followup'))
  assert.ok(registry.calls.some(call => call[0] === 'attach'))
}))

test('没有 workspaceGroup 时任务执行器保持原有行为', () => withTempDir(async dir => {
  const registry = createFakeRegistry()
  const { ctx, log, state } = createRunnerHarness()
  state.registry = registry
  const runner = createDshWorkRunner(ctx, { resolveModel: () => ({ provider: 'p', model: 'm' }) })
  const { workspaceDir, deliverablesDir } = await prepareTaskDirs(dir)
  const result = await runner({ title: '打包', description: '构建并回传', workspaceDir, deliverablesDir })
  assert.match(result.summary, /任务完成/)
  assert.equal(registry.calls.length, 0)
  assert.ok(log.includes('followup'))
}))
