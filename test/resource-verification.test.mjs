import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeConfiguration } from '../lib/node-configuration.mjs'
import { VERIFIABLE_WRITE_ACTIONS, gitAuthEnv, needsWriteVerification, runCommand, verifiableWriteActions } from '../lib/resource-verification.mjs'

function memorySecrets() {
  const values = new Map()
  return { values, get: async ref => values.get(ref), set: async (ref, value) => { values.set(ref, value) }, remove: async ref => { values.delete(ref) } }
}
const catalog = { defaultSelection: { provider: 'default-provider', model: 'default-model' }, models: [{ provider: 'default-provider', id: 'default-model', name: 'Default' }] }

async function makeConfig(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mesh-write-verify-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const secrets = memorySecrets()
  const config = new NodeConfiguration({ rootDir: root, nodeId: 'node-test', secretStore: secrets, modelCatalog: async () => catalog, modelProbe: async () => ({ ok: true, message: 'test' }), ...(options.extra || {}) })
  await config.init()
  return { root, config, secrets }
}

async function saveResources(config, resources) {
  const view = await config.nodeView()
  return config.saveDesired({ ...view.desired, resources }, { expectedRevision: view.desired.revision })
}

async function makeGitRemote(t, base) {
  const seed = join(base, 'seed'); await mkdir(seed, { recursive: true })
  assert.equal((await runCommand('git', ['init', '-b', 'main', seed])).ok, true)
  await writeFile(join(seed, 'README.md'), '# demo\n')
  assert.equal((await runCommand('git', ['-C', seed, 'add', '.'])).ok, true)
  assert.equal((await runCommand('git', ['-C', seed, '-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'initial'])).ok, true)
  const bare = join(base, 'remote.git')
  assert.equal((await runCommand('git', ['init', '--bare', '-b', 'main', bare])).ok, true)
  assert.equal((await runCommand('git', ['-C', seed, 'push', bare, 'main'])).ok, true)
  const head = (await runCommand('git', ['-C', bare, 'rev-parse', 'HEAD'])).stdout.trim()
  return { locator: bare, bare, head }
}

async function makeSvnRepo(t, base) {
  const repoPath = join(base, 'svn-repo')
  assert.equal((await runCommand('svnadmin', ['create', repoPath])).ok, true, 'svnadmin create 失败')
  const url = 'file:///' + repoPath.split('\\').join('/')
  const wc = join(base, 'svn-seed'); await mkdir(wc, { recursive: true })
  assert.equal((await runCommand('svn', ['checkout', url, wc, '--non-interactive'])).ok, true)
  await writeFile(join(wc, 'README.md'), '# demo\n')
  assert.equal((await runCommand('svn', ['add', join(wc, 'README.md'), '--non-interactive'])).ok, true)
  const commit = await runCommand('svn', ['commit', '-m', 'initial', wc, '--non-interactive'])
  assert.equal(commit.ok, true, commit.stderr)
  return { url, repoPath }
}

const readGrant = { action: 'read', scope: {} }
function gitResource(over = {}) {
  return { id: 'git-src', name: 'Git 源码', kind: 'git', locator: '', auth: { method: 'none' }, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }, { action: 'commit_local', scope: {} }], ...over }
}
function svnResource(over = {}) {
  return { id: 'svn-src', name: 'SVN 仓库', kind: 'svn', locator: '', auth: { method: 'none' }, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }, { action: 'commit_local', scope: {} }], ...over }
}

test('可验证写入动作按资源类型限定，远端动作不在验证范围', () => {
  assert.deepEqual(VERIFIABLE_WRITE_ACTIONS, { local: ['edit_workspace'], git: ['edit_workspace', 'commit_local'], svn: ['edit_workspace', 'commit_local'] })
  const git = { kind: 'git', ceiling: [{ action: 'read' }, { action: 'edit_workspace' }, { action: 'commit_local' }, { action: 'publish_branch' }, { action: 'propose_change' }, { action: 'merge_change' }] }
  assert.deepEqual(verifiableWriteActions(git), ['edit_workspace', 'commit_local'])
  assert.deepEqual(verifiableWriteActions({ kind: 'local', ceiling: [{ action: 'edit_workspace' }, { action: 'deploy' }] }), ['edit_workspace'])
  assert.equal(needsWriteVerification({ kind: 'svn', ceiling: [readGrant] }), false)
  assert.equal(needsWriteVerification({ kind: 'zentao', ceiling: [{ action: 'update_work_item' }] }), false)
  assert.equal(needsWriteVerification({ kind: 'local', ceiling: [readGrant] }), false)
})

test('写入上限未确认时自检被硬门禁拒绝且无副作用', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  await assert.rejects(() => config.checkNode(), error => {
    assert.equal(error.code, 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
    assert.equal(error.status, 409)
    assert.match(error.message, /真实执行写入/)
    assert.match(error.message, /不可回滚/)
    assert.match(error.message, /仓库历史/)
    assert.match(error.message, /回滚/)
    assert.match(error.message, /手动处理/)
    return true
  })
  await assert.rejects(() => config.checkNode({ confirmWriteActions: false }), error => error.code === 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
  assert.equal(config.checkState(config.state.node.desired.revision), null)
  assert.equal(existsSync(join(root, 'verification')), false)
  assert.equal(JSON.stringify(config.state.node.checks || {}).includes('verification'), false)
  const source = join(root, 'plain'); await mkdir(source)
  await saveResources(config, [{ id: 'plain-dir', name: '只读目录', kind: 'local', locator: source, auth: { method: 'none' }, ceiling: [readGrant] }])
  const check = await config.checkNode()
  assert.equal(check.resources['plain-dir'].status, 'ok')
  assert.equal(check.resources['plain-dir'].verification, undefined)
})

test('checkResource 单资源检查同样受确认门禁并返回该资源记录', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  const source = join(root, 'plain'); await mkdir(source)
  await saveResources(config, [gitResource({ locator: git.locator }), { id: 'plain-dir', name: '只读目录', kind: 'local', locator: source, auth: { method: 'none' }, ceiling: [readGrant] }])
  const check = await config.checkNode({ confirmWriteActions: true })
  assert.equal(check.canStart, true)
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  await assert.rejects(() => config.checkResource('git-src'), error => error.code === 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
  const single = await config.checkResource('git-src', { confirmWriteActions: true })
  assert.equal(single.resourceId, 'git-src')
  assert.ok(single.verification)
  assert.ok(single.provenActions.includes('commit_local'))
  const plain = await config.checkResource('plain-dir')
  assert.equal(plain.status, 'ok')
  assert.equal(plain.verification, undefined)
})

test('Git 写入验证：确认后真实克隆、写入、本地提交并完整清理，源仓库历史不变', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  const check = await config.checkNode({ confirmWriteActions: true })
  assert.equal(check.canStart, true)
  const rc = check.resources['git-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['commit_local', 'edit_workspace', 'read'])
  assert.ok(rc.verification)
  assert.equal(rc.verification.actions.length, 2)
  assert.ok(rc.verification.actions.every(action => action.ok), JSON.stringify(rc.verification.actions))
  assert.equal(rc.verification.rollback.status, 'clean')
  assert.ok(rc.verification.rollback.items.every(item => item.status === 'clean' && item.manualActionRequired === false))
  assert.match(rc.verification.rollback.summary, /未向远端推送/)
  const refs = (await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim()
  assert.equal(refs, git.head)
  const bareLog = await runCommand('git', ['-C', git.bare, 'log', '--all', '--format=%s'])
  assert.equal(bareLog.stdout.includes('dwm-write-verification'), false)
  const verif = join(root, 'verification')
  assert.equal(existsSync(verif) ? (await readdir(verif)).length : 0, 0)
  assert.equal(check.items.some(item => item.code === 'WRITE_VERIFICATION_FAILED' || item.code === 'WRITE_VERIFICATION_ROLLBACK_REQUIRED' || item.code === 'WRITE_VERIFICATION_RESIDUE'), false)
  const saved = JSON.parse(await readFile(join(root, 'configuration.json'), 'utf8'))
  const persisted = saved.node.checks.byRevision[String(config.state.node.desired.revision)].resources['git-src']
  assert.ok(persisted.verification)
  assert.equal(persisted.verification.rollback.status, 'clean')
})

test('Git 提交失败不写入 provenActions，自检给出失败原因与非阻断提示，工作流必需动作带失败原因', async t => {
  const { root, config } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => {
    if (cmd === 'git' && args.includes('commit')) return { ok: false, code: 1, stdout: '', stderr: 'injected commit failure' }
    return runCommand(cmd, args, opts)
  } } })
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['git-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['edit_workspace', 'read'])
  const commitAction = rc.verification.actions.find(action => action.action === 'commit_local')
  assert.equal(commitAction.ok, false)
  assert.match(commitAction.message, /injected commit failure/)
  assert.equal(check.canStart, true)
  const failed = check.items.find(item => item.code === 'WRITE_VERIFICATION_FAILED')
  assert.ok(failed)
  assert.equal(failed.severity, 'warning')
  assert.equal(failed.blocking, false)
  assert.equal(failed.resourceId, 'git-src')
  assert.match(failed.message, /Git 源码/)
  assert.match(failed.message, /本地提交/)
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const draft = await config.saveWorkflow({ name: '写提交', description: '验证提交能力', resources: ['git-src'], permissions: [{ resourceId: 'git-src', action: 'commit_local', required: true }] })
  const wfCheck = await config.checkWorkflow(draft.id, { confirmWriteActions: true })
  assert.equal(wfCheck.ok, false)
  const blocker = wfCheck.blockers.find(item => item.code === 'CAPABILITY_UNAVAILABLE')
  assert.ok(blocker)
  assert.match(blocker.message, /尚未被实际验证：/)
  assert.match(blocker.message, /injected commit failure/)
  const optional = await config.saveWorkflow({ ...draft, name: '可选提交', permissions: [{ resourceId: 'git-src', action: 'commit_local', required: false }] })
  const optCheck = await config.checkWorkflow(optional.id, { confirmWriteActions: true })
  assert.equal(optCheck.ok, true)
  assert.ok(optCheck.narrowed.some(item => item.code === 'CAPABILITY_NARROWED'))
})

test('local 写入验证在隔离临时目录进行，源目录不变', async t => {
  const { root, config } = await makeConfig(t)
  const source = join(root, 'source-dir'); await mkdir(source)
  await writeFile(join(source, 'keep.txt'), 'keep')
  await saveResources(config, [{ id: 'local-src', name: '本机目录', kind: 'local', locator: source, auth: { method: 'none' }, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }] }])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['local-src']
  assert.equal(rc.status, 'ok')
  assert.ok(rc.provenActions.includes('edit_workspace'))
  assert.equal(rc.verification.actions.length, 1)
  assert.ok(rc.verification.actions[0].ok)
  assert.equal(rc.verification.rollback.status, 'clean')
  assert.deepEqual(await readdir(source), ['keep.txt'])
  const verif = join(root, 'verification')
  assert.equal(existsSync(verif) ? (await readdir(verif)).length : 0, 0)
})

test('SVN 真实提交后回滚删除，提交历史残留按 residue 披露且无需手动', async t => {
  const { root, config } = await makeConfig(t)
  const svn = await makeSvnRepo(t, root)
  await saveResources(config, [svnResource({ locator: svn.url })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['svn-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['commit_local', 'edit_workspace', 'read'])
  assert.ok(rc.verification.actions.every(action => action.ok))
  assert.equal(rc.verification.rollback.status, 'residue')
  const commitItem = rc.verification.rollback.items.find(item => item.action === 'commit_local')
  assert.equal(commitItem.status, 'residue')
  assert.equal(commitItem.manualActionRequired, false)
  assert.match(commitItem.message, /r\d+/)
  assert.match(commitItem.message, /仓库历史/)
  assert.match(commitItem.message, /无法从历史回滚/)
  assert.ok(commitItem.location.includes(svn.url))
  assert.match(commitItem.location, /r\d+/)
  const ls = await runCommand('svn', ['ls', '--non-interactive', svn.url])
  assert.equal(ls.stdout.includes('dwm-write-verification'), false)
  assert.ok(ls.stdout.includes('README.md'))
  const log = await runCommand('svn', ['log', '--non-interactive', svn.url])
  const revs = [...log.stdout.matchAll(/^r(\d+) \|/gm)].map(match => Number(match[1]))
  assert.deepEqual(revs.sort((a, b) => a - b), [1, 2, 3])
  assert.equal(log.stdout.includes('dwm-write-verification'), true)
  const residue = check.items.find(item => item.code === 'WRITE_VERIFICATION_RESIDUE')
  assert.ok(residue)
  assert.equal(residue.severity, 'warning')
  assert.equal(residue.blocking, false)
  assert.match(residue.message, /SVN 仓库/)
  assert.equal(check.canStart, true)
  const verif = join(root, 'verification')
  assert.equal(existsSync(verif) ? (await readdir(verif)).length : 0, 0)
})

test('SVN 回滚提交失败时报告 failed、需手动处理并给出修订与 URL 位置', async t => {
  const { root, config } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => {
    if (cmd === 'svn' && args[0] === 'commit' && args.some(arg => typeof arg === 'string' && arg.includes('rollback'))) {
      return { ok: false, code: 1, stdout: '', stderr: 'svn: E165001: Commit blocked by pre-commit hook (injected)' }
    }
    return runCommand(cmd, args, opts)
  } } })
  const svn = await makeSvnRepo(t, root)
  await saveResources(config, [svnResource({ locator: svn.url })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['svn-src']
  assert.equal(rc.status, 'ok')
  assert.ok(rc.provenActions.includes('commit_local'))
  assert.equal(rc.verification.rollback.status, 'failed')
  const item = rc.verification.rollback.items.find(entry => entry.action === 'commit_local')
  assert.equal(item.status, 'failed')
  assert.equal(item.manualActionRequired, true)
  assert.match(item.message, /手动/)
  assert.match(item.message, /E165001/)
  assert.match(item.message, /r2/)
  assert.ok(item.location.includes(svn.url))
  assert.match(item.location, /r2/)
  const ls = await runCommand('svn', ['ls', '--non-interactive', svn.url])
  assert.ok(ls.stdout.includes('dwm-write-verification'))
  const warning = check.items.find(entry => entry.code === 'WRITE_VERIFICATION_ROLLBACK_REQUIRED')
  assert.ok(warning)
  assert.equal(warning.severity, 'warning')
  assert.equal(warning.blocking, false)
  assert.match(warning.message, /SVN 仓库/)
  assert.match(warning.message, /手动/)
})

test('读取失败的资源不执行任何写入探测', async t => {
  const { root, config } = await makeConfig(t)
  await saveResources(config, [gitResource({ id: 'git-missing', locator: join(root, 'missing.git') })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['git-missing']
  assert.equal(rc.status, 'blocked')
  assert.deepEqual(rc.provenActions, [])
  assert.equal(rc.verification, undefined)
  assert.equal(existsSync(join(root, 'verification')), false)
})

test('真实写入验证通过后，必需 edit_workspace/commit_local 的工作流可过自检并发布', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  const check = await config.checkNode({ confirmWriteActions: true })
  assert.equal(check.canStart, true)
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const draft = await config.saveWorkflow({ name: '修改并提交', description: '真实写入验证', resources: ['git-src'], permissions: [
    { resourceId: 'git-src', action: 'read', required: true },
    { resourceId: 'git-src', action: 'edit_workspace', required: true },
    { resourceId: 'git-src', action: 'commit_local', required: true },
  ] })
  const wfCheck = await config.checkWorkflow(draft.id)
  assert.equal(wfCheck.ok, true)
  assert.deepEqual(wfCheck.effective.map(permission => permission.action), ['read', 'edit_workspace', 'commit_local'])
  await config.publishWorkflow(draft.id)
  const allowed = config.authorizeAction({ workflowId: draft.id, workflowRevision: draft.draft.revision, resourceId: 'git-src', action: 'commit_local', scope: {} })
  assert.equal(allowed.allowed, true)
  const refs = (await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim()
  assert.equal(refs, git.head)
})

test('凭据不进入检查状态、verification 与持久化 JSON', async t => {
  const secretValue = 'TOPSECRET-token-9f3k'
  const { root, config, secrets } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => {
    if (cmd === 'git' && args.includes('commit')) return { ok: false, code: 1, stdout: '', stderr: `fatal: ${secretValue} authorization denied` }
    return runCommand(cmd, args, opts)
  } } })
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ id: 'git-auth', locator: git.locator, auth: { method: 'token' } })])
  secrets.values.set('node-resource-git-auth', secretValue)
  const check = await config.checkNode({ confirmWriteActions: true })
  assert.equal(JSON.stringify(check).includes(secretValue), false)
  const persistedText = await readFile(join(root, 'configuration.json'), 'utf8')
  assert.equal(persistedText.includes(secretValue), false)
  const commitAction = check.resources['git-auth'].verification.actions.find(action => action.action === 'commit_local')
  assert.equal(commitAction.ok, false)
  assert.match(commitAction.message, /已隐藏/)
})
test('Git 仅声明 edit_workspace 时绝不执行提交，provenActions 与动作记录不含 commit_local', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }] })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['git-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['edit_workspace', 'read'])
  assert.deepEqual(rc.verification.actions.map(action => action.action), ['edit_workspace'])
  assert.ok(rc.verification.actions.every(action => action.ok))
  assert.equal(rc.verification.rollback.status, 'clean')
  assert.ok(rc.verification.rollback.items.every(item => item.status === 'clean' && item.location === '' && item.manualActionRequired === false))
  const refs = (await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim()
  assert.equal(refs, git.head)
  const bareLog = await runCommand('git', ['-C', git.bare, 'log', '--all', '--format=%s'])
  assert.equal(bareLog.stdout.includes('dwm-write-verification'), false)
  const verif = join(root, 'verification')
  assert.equal(existsSync(verif) ? (await readdir(verif)).length : 0, 0)
})

test('SVN 仅声明 edit_workspace 时不产生任何提交，仓库修订数不变', async t => {
  const { root, config } = await makeConfig(t)
  const svn = await makeSvnRepo(t, root)
  await saveResources(config, [svnResource({ locator: svn.url, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }] })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['svn-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['edit_workspace', 'read'])
  assert.deepEqual(rc.verification.actions.map(action => action.action), ['edit_workspace'])
  assert.ok(rc.verification.actions.every(action => action.ok))
  assert.equal(rc.verification.rollback.status, 'clean')
  assert.ok(rc.verification.rollback.items.every(item => item.status === 'clean' && item.location === '' && item.manualActionRequired === false))
  const log = await runCommand('svn', ['log', '--non-interactive', svn.url])
  const revs = [...log.stdout.matchAll(/^r(\d+) \|/gm)].map(match => Number(match[1]))
  assert.deepEqual(revs, [1])
  const ls = await runCommand('svn', ['ls', '--non-interactive', svn.url])
  assert.equal(ls.stdout.includes('dwm-write-verification'), false)
})

test('SVN 仅声明 commit_local 时只记录提交动作且回滚残留正常披露', async t => {
  const { root, config } = await makeConfig(t)
  const svn = await makeSvnRepo(t, root)
  await saveResources(config, [svnResource({ locator: svn.url, ceiling: [readGrant, { action: 'commit_local', scope: {} }] })])
  const check = await config.checkNode({ confirmWriteActions: true })
  const rc = check.resources['svn-src']
  assert.equal(rc.status, 'ok')
  assert.deepEqual([...rc.provenActions].sort(), ['commit_local', 'read'])
  assert.deepEqual(rc.verification.actions.map(action => action.action), ['commit_local'])
  assert.ok(rc.verification.actions[0].ok)
  assert.equal(rc.verification.rollback.status, 'residue')
  const item = rc.verification.rollback.items.find(entry => entry.action === 'commit_local')
  assert.equal(item.status, 'residue')
  assert.ok(item.location.includes(svn.url))
  const log = await runCommand('svn', ['log', '--non-interactive', svn.url])
  const revs = [...log.stdout.matchAll(/^r(\d+) \|/gm)].map(match => Number(match[1]))
  assert.deepEqual(revs.sort((a, b) => a - b), [1, 2, 3])
})
test('工作流自检对旧资源检查记录触发真实写入验证，确认后刷新并发布', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  await config.checkNode({ confirmWriteActions: true })
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const appliedRevision = config.state.node.applied.revision
  const oldCheck = config.checkState(appliedRevision)
  oldCheck.resources['git-src'] = { revision: appliedRevision, resourceId: 'git-src', checkedAt: new Date(0).toISOString(), provenActions: ['read'], status: 'ok', message: '读取正常', facts: [] }
  await config.persist()
  const draft = await config.saveWorkflow({ name: '旧记录刷新', description: '申请写入动作', resources: ['git-src'], permissions: [{ resourceId: 'git-src', action: 'read', required: true }, { resourceId: 'git-src', action: 'edit_workspace', required: true }, { resourceId: 'git-src', action: 'commit_local', required: true }] })
  await assert.rejects(() => config.checkWorkflow(draft.id), error => {
    assert.equal(error.code, 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
    assert.equal(error.status, 409)
    assert.match(error.message, /真实执行写入/)
    return true
  })
  assert.equal(existsSync(join(root, 'verification')), false)
  assert.equal((await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim(), git.head)
  const refreshed = await config.checkWorkflow(draft.id, { confirmWriteActions: true })
  assert.equal(refreshed.ok, true)
  assert.deepEqual(refreshed.blockers, [])
  assert.deepEqual(refreshed.resourceWarnings, [])
  assert.deepEqual(refreshed.effective.map(permission => permission.action), ['read', 'edit_workspace', 'commit_local'])
  const appliedCheck = config.checkState(appliedRevision)
  assert.deepEqual([...appliedCheck.resources['git-src'].provenActions].sort(), ['commit_local', 'edit_workspace', 'read'])
  assert.equal(appliedCheck.resources['git-src'].verification.rollback.status, 'clean')
  await config.publishWorkflow(draft.id)
  assert.equal((await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim(), git.head)
})

test('工作流只申请读取时不要求确认也不写 verification', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  await config.checkNode({ confirmWriteActions: true })
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const stored = config.checkState(config.state.node.applied.revision).resources['git-src']
  delete stored.verification
  stored.provenActions = ['read']
  await config.persist()
  const draft = await config.saveWorkflow({ name: '只读工作流', description: '只申请读取', resources: ['git-src'], permissions: [{ resourceId: 'git-src', action: 'read', required: true }] })
  const checked = await config.checkWorkflow(draft.id)
  assert.equal(checked.ok, true)
  assert.equal(existsSync(join(root, 'verification')), false)
  assert.equal(config.checkState(config.state.node.applied.revision).resources['git-src'].verification, undefined)
})

test('工作流申请 ceiling 未声明的动作不触发探测仍按原规则阻断', async t => {
  const { root, config } = await makeConfig(t)
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator, ceiling: [readGrant, { action: 'edit_workspace', scope: {} }] })])
  await config.checkNode({ confirmWriteActions: true })
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const draft = await config.saveWorkflow({ name: '未声明提交', description: '申请上限未声明的提交', resources: ['git-src'], permissions: [{ resourceId: 'git-src', action: 'commit_local', required: true }] })
  const checked = await config.checkWorkflow(draft.id)
  assert.equal(checked.ok, false)
  assert.ok(checked.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE'))
  assert.equal(existsSync(join(root, 'verification')), false)
  assert.equal((await runCommand('git', ['-C', git.bare, 'rev-parse', '--all'])).stdout.trim(), git.head)
})

test('工作流自检刷新后 resourceWarnings 含写入验证失败提示且旧提示被清理', async t => {
  const { root, config } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => {
    if (cmd === 'git' && args.includes('commit')) return { ok: false, code: 1, stdout: '', stderr: 'injected commit failure' }
    return runCommand(cmd, args, opts)
  } } })
  const git = await makeGitRemote(t, root)
  await saveResources(config, [gitResource({ locator: git.locator })])
  await config.checkNode({ confirmWriteActions: true })
  await config.apply({ expectedRevision: config.state.node.desired.revision })
  const draft = await config.saveWorkflow({ name: '提交失败', description: '提交探测失败场景', resources: ['git-src'], permissions: [{ resourceId: 'git-src', action: 'commit_local', required: true }] })
  await assert.rejects(() => config.checkWorkflow(draft.id), error => error.code === 'WRITE_VERIFICATION_CONFIRM_REQUIRED')
  const checked = await config.checkWorkflow(draft.id, { confirmWriteActions: true })
  assert.equal(checked.ok, false)
  assert.ok(checked.blockers.some(item => item.code === 'CAPABILITY_UNAVAILABLE' && /injected commit failure/.test(item.message)))
  assert.ok(checked.resourceWarnings.some(item => item.code === 'WRITE_VERIFICATION_FAILED' && item.resourceId === 'git-src'))
  const appliedCheck = config.checkState(config.state.node.applied.revision)
  assert.equal(appliedCheck.items.filter(item => item.code === 'WRITE_VERIFICATION_FAILED').length, 1)
})

test('gitAuthEnv 只为登录方式携带 Basic 请求头，无需登录不带 GIT_CONFIG_*', () => {
  const basic = gitAuthEnv({ auth: { method: 'basic', username: 'alice' } }, 'pw')
  assert.equal(basic.GIT_CONFIG_COUNT, '1')
  assert.equal(basic.GIT_CONFIG_KEY_0, 'http.extraHeader')
  assert.equal(basic.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('alice:pw').toString('base64')}`)
  const token = gitAuthEnv({ auth: { method: 'token', username: '' } }, 'tk')
  assert.equal(token.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('oauth2:tk').toString('base64')}`)
  assert.deepEqual(gitAuthEnv({ auth: { method: 'none' } }, ''), {})
})

test('资源检查以 extraHeader 携带凭据，无需登录检查的 env 不含 GIT_CONFIG_*', async t => {
  const calls = []
  const { config, secrets } = await makeConfig(t, { extra: { commandRunner: async (cmd, args, opts) => { calls.push({ cmd, args, env: opts?.env || {} }); return { ok: true, stdout: '', stderr: '' } } } })
  await saveResources(config, [
    gitResource({ id: 'git-auth-env', locator: 'https://example.com/env.git', auth: { method: 'basic', username: 'bob' }, ceiling: [readGrant] }),
    gitResource({ id: 'git-open-env', locator: 'https://example.com/open.git', ceiling: [readGrant] }),
  ])
  secrets.values.set('node-resource-git-auth-env', 'env-secret-42')
  const check = await config.checkNode()
  assert.equal(check.resources['git-auth-env'].status, 'ok')
  assert.equal(check.resources['git-open-env'].status, 'ok')
  const authCall = calls.find(call => call.args.includes('https://example.com/env.git'))
  assert.equal(authCall.env.GIT_CONFIG_COUNT, '1')
  assert.equal(authCall.env.GIT_CONFIG_KEY_0, 'http.extraHeader')
  assert.equal(authCall.env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('bob:env-secret-42').toString('base64')}`)
  const openCall = calls.find(call => call.args.includes('https://example.com/open.git'))
  assert.equal(Object.keys(openCall.env).some(key => key.startsWith('GIT_CONFIG_')), false, '无需登录检查不携带 GIT_CONFIG 凭据')
})

test('Git 检查失败三分支：无需登录提示配置凭据、带凭据提示重新保存、其他失败脱敏只留首行', async t => {
  const authFailing = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: false, code: 128, stdout: '', stderr: "fatal: Authentication failed for 'https://example.com/x.git/'" }) } })
  await saveResources(authFailing.config, [gitResource({ id: 'git-none-auth', locator: 'https://example.com/x.git', ceiling: [readGrant] })])
  const noneCheck = await authFailing.config.checkNode()
  const noneMessage = noneCheck.resources['git-none-auth'].message
  assert.equal(noneCheck.resources['git-none-auth'].status, 'blocked')
  assert.match(noneMessage, /要求登录/)
  assert.match(noneMessage, /当前登录方式为“无需登录”/)
  assert.match(noneMessage, /本次检查未携带资源凭据/)
  assert.match(noneMessage, /访问令牌或用户名与口令/)
  assert.match(noneMessage, /填写凭据并保存后重新检查/)
  assert.equal(/已保存的登录凭据/.test(noneMessage), false, '无需登录文案不声称已保存凭据被拒')
  const rejected = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: false, code: 128, stdout: '', stderr: 'remote: HTTP Basic: Access denied Authentication failed' }) } })
  await saveResources(rejected.config, [gitResource({ id: 'git-auth-reject', locator: 'https://example.com/x.git', auth: { method: 'token' }, ceiling: [readGrant] })])
  rejected.secrets.values.set('node-resource-git-auth-reject', 'rejected-secret')
  const rejectMessage = (await rejected.config.checkNode()).resources['git-auth-reject'].message
  assert.match(rejectMessage, /仓库拒绝了已保存的登录凭据，或该身份不能读取仓库/)
  assert.match(rejectMessage, /确认凭据权限后重新保存凭据并重新检查/)
  const leakSecret = 'leaky-token-77ab'
  const broken = await makeConfig(t, { extra: { commandRunner: async () => ({ ok: false, code: 128, stdout: '', stderr: `fatal: unable to access https://example.com: ${leakSecret} appears here\nsecond line must not show` }) } })
  await saveResources(broken.config, [gitResource({ id: 'git-broken-msg', locator: 'https://example.com/y.git', auth: { method: 'token' }, ceiling: [readGrant] })])
  broken.secrets.values.set('node-resource-git-broken-msg', leakSecret)
  const brokenMessage = (await broken.config.checkNode()).resources['git-broken-msg'].message
  assert.match(brokenMessage, /^Git 读取失败：fatal: unable to access https:\/\/example\.com: \[已隐藏凭据\] appears here$/)
  assert.equal(brokenMessage.includes(leakSecret), false)
  assert.equal(brokenMessage.includes('second line'), false, '只保留首行')
})