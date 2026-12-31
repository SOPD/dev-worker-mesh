import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const VERIFIABLE_WRITE_ACTIONS = Object.freeze({
  local: Object.freeze(['edit_workspace']),
  git: Object.freeze(['edit_workspace', 'commit_local']),
  svn: Object.freeze(['edit_workspace', 'commit_local']),
})

export function verifiableWriteActions(resource) {
  const allowed = new Set(VERIFIABLE_WRITE_ACTIONS[resource?.kind] || [])
  const result = []
  for (const grant of Array.isArray(resource?.ceiling) ? resource.ceiling : []) {
    if (allowed.has(grant?.action) && !result.includes(grant.action)) result.push(grant.action)
  }
  return result
}

export function needsWriteVerification(resource) {
  return verifiableWriteActions(resource).length > 0
}

export function runCommand(command, args, { env = {}, input, cwd, timeoutMs = 15000 } = {}) {
  return new Promise(resolveRun => {
    let stdout = ''; let stderr = ''; let settled = false
    const child = spawn(command, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env }, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    const finish = (code, extra = '') => {
      if (settled) return; settled = true; clearTimeout(timer)
      resolveRun({ ok: code === 0, code, stdout, stderr: stderr + extra })
    }
    const timer = setTimeout(() => { try { child.kill() } catch {} finish(124, '\n[命令超时]') }, timeoutMs)
    child.on('error', error => finish(1, String(error?.message || error)))
    child.stdout.on('data', chunk => { if (stdout.length < 50000) stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { if (stderr.length < 50000) stderr += chunk.toString('utf8') })
    child.on('close', code => finish(code ?? 1))
    if (input !== undefined) child.stdin.end(input)
  })
}

export function gitAuthEnv(resource, secret) {
  const env = {}
  if (resource?.auth?.method !== 'none') {
    const encoded = Buffer.from(`${resource.auth.username || 'oauth2'}:${secret}`).toString('base64')
    env.GIT_CONFIG_COUNT = '1'; env.GIT_CONFIG_KEY_0 = 'http.extraHeader'; env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${encoded}`
  }
  return env
}

export const scrub = (text, secret) => {
  let out = String(text ?? '')
  if (!secret) return out
  const raw = String(secret)
  if (out.includes(raw)) out = out.split(raw).join('[已隐藏凭据]')
  const encoded = Buffer.from(raw).toString('base64')
  if (out.includes(encoded)) out = out.split(encoded).join('[已隐藏凭据]')
  return out
}

export const brief = (text, secret, max = 240) => scrub(String(text ?? '').split('\n').map(line => line.trim()).filter(Boolean)[0] || '', secret).slice(0, max)

async function removeDir(dir) {
  try { await rm(dir, { recursive: true, force: true }); return { ok: true, error: '' } }
  catch (error) { return { ok: false, error: String(error?.message || error) } }
}

async function pruneVerificationRoot(rootDir) {
  const dir = join(rootDir, 'verification')
  try {
    const entries = await readdir(dir)
    if (entries.length) return
    await rm(dir, { recursive: true, force: true })
  } catch {}
}

function rollbackStatusOf(items) {
  if (items.some(item => item.status === 'failed')) return 'failed'
  if (items.some(item => item.status === 'residue')) return 'residue'
  return 'clean'
}

function parseSvnRevision(text) {
  for (const pattern of [/Committed revision (\d+)/i, /提交修订版本\s*:?\s*(\d+)/, /revision (\d+) committed/i]) {
    const match = pattern.exec(String(text ?? ''))
    if (match) return Number(match[1])
  }
  return null
}

export async function verifyResourceWrites({ resource, secret = '', rootDir, run = runCommand }) {
  const declared = verifiableWriteActions(resource)
  if (!declared.length) return null
  const context = { resource, secret: secret || '', rootDir: resolve(rootDir), run: typeof run === 'function' ? run : runCommand, declared: new Set(declared) }
  let outcome
  try {
    outcome = resource.kind === 'local' ? await verifyLocalWrites(context)
      : resource.kind === 'git' ? await verifyGitWrites(context)
      : resource.kind === 'svn' ? await verifySvnWrites(context)
      : null
  } catch (error) {
    outcome = { actions: [{ action: declared[0], ok: false, message: brief(error?.message || error, secret) || '写入验证内部错误' }], items: [], facts: [], summary: '写入验证内部错误，未产生仓库变更或残留。' }
  }
  if (!outcome) return null
  const { actions, items, facts, summary } = outcome
  return {
    actions,
    provenActions: actions.filter(action => action.ok).map(action => action.action),
    facts: facts || [],
    rollback: { status: rollbackStatusOf(items), summary, items },
  }
}

async function verifyLocalWrites(context) {
  const { secret, rootDir } = context
  const actions = []; const items = []; const facts = []
  const dir = join(rootDir, 'verification', `local-${randomUUID()}`)
  await mkdir(dir, { recursive: true })
  try {
    const name = `dwm-write-verification-${randomUUID()}.txt`
    const content = `dev-worker-mesh write verification ${randomUUID()}`
    await writeFile(join(dir, name), content, 'utf8')
    const readBack = await readFile(join(dir, name), 'utf8')
    if (readBack !== content) throw new Error('探测文件读回内容不一致')
    await rm(join(dir, name), { force: true })
    actions.push({ action: 'edit_workspace', ok: true, message: '已在节点数据目录下的隔离临时目录真实写入并读回探测文件，未修改资源源目录。' })
    facts.push('local edit_workspace 真实探测通过')
  } catch (error) {
    actions.push({ action: 'edit_workspace', ok: false, message: brief(error?.message || error, secret) })
  }
  const cleaned = await removeDir(dir)
  items.push({
    action: 'edit_workspace',
    status: cleaned.ok ? 'clean' : 'failed',
    message: cleaned.ok ? '隔离临时目录已删除，无残留。' : `隔离临时目录删除失败，请手动删除：${scrub(cleaned.error, secret)}`,
    location: cleaned.ok ? '' : dir,
    manualActionRequired: !cleaned.ok,
  })
  await pruneVerificationRoot(rootDir)
  return { actions, items, facts, summary: cleaned.ok
    ? '写入探测只使用隔离临时目录且已全部清理，无残留。'
    : `写入探测的隔离临时目录清理失败，请手动删除：${dir}` }
}

async function verifyGitWrites(context) {
  const { resource, secret, rootDir, run, declared } = context
  const doEdit = declared.has('edit_workspace')
  const doCommit = declared.has('commit_local')
  const actions = []; const items = []; const facts = []
  const dir = join(rootDir, 'verification', `git-${randomUUID()}`)
  const env = gitAuthEnv(resource, secret)
  const clone = await run('git', ['clone', resource.locator, dir], { env, timeoutMs: 60000 })
  if (!clone.ok) {
    const reason = brief(clone.stderr || clone.stdout, secret)
    if (doEdit) actions.push({ action: 'edit_workspace', ok: false, message: `Git 克隆失败，无法执行写入探测：${reason}` })
    if (doCommit) actions.push({ action: 'commit_local', ok: false, message: '前置克隆失败，未执行提交。' })
    const cleaned = await removeDir(dir)
    items.push(
      ...(doEdit ? [{ action: 'edit_workspace', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '克隆失败，未产生有效工作副本；临时目录已清理。' : `临时目录删除失败，请手动删除：${scrub(cleaned.error, secret)}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
      ...(doCommit ? [{ action: 'commit_local', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '未产生本地提交。' : `临时目录（可能含部分克隆）清理失败，请手动删除：${dir}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
    )
    await pruneVerificationRoot(rootDir)
    return { actions, items, facts, summary: cleaned.ok ? 'Git 克隆失败，未产生任何写入；临时目录已清理。' : `Git 克隆失败；临时目录清理失败，请手动删除：${dir}` }
  }
  const headBefore = await run('git', ['-C', dir, 'rev-parse', 'HEAD'], { env })
  const before = headBefore.ok ? headBefore.stdout.trim() : ''
  const probeName = `dwm-write-verification-${randomUUID()}.txt`
  let probeWritten = false
  try {
    const content = `dev-worker-mesh write verification ${randomUUID()}`
    await writeFile(join(dir, probeName), content, 'utf8')
    const readBack = await readFile(join(dir, probeName), 'utf8')
    if (readBack !== content) throw new Error('探测文件读回内容不一致')
    probeWritten = true
    if (doEdit) {
      actions.push({ action: 'edit_workspace', ok: true, message: '已在临时克隆中真实写入并读回探测文件。' })
      facts.push('git edit_workspace 真实探测通过')
    }
  } catch (error) {
    if (doEdit) actions.push({ action: 'edit_workspace', ok: false, message: brief(error?.message || error, secret) })
  }
  let committed = false
  if (doCommit) {
    if (!probeWritten) {
      actions.push({ action: 'commit_local', ok: false, message: '前置修改失败，未执行提交。' })
    } else {
      const add = await run('git', ['-C', dir, 'add', '--', probeName], { env })
      if (!add.ok) {
        actions.push({ action: 'commit_local', ok: false, message: `git add 失败，未执行提交：${brief(add.stderr || add.stdout, secret)}` })
      } else {
        const commit = await run('git', ['-C', dir, '-c', 'user.name=dev-worker-mesh', '-c', 'user.email=dwm-verification@localhost', '-c', 'commit.gpgsign=false', 'commit', '-m', `dev-worker-mesh write verification probe ${probeName}`], { env })
        if (!commit.ok) {
          actions.push({ action: 'commit_local', ok: false, message: `本地提交失败：${brief(commit.stderr || commit.stdout, secret)}` })
        } else {
          const headAfter = await run('git', ['-C', dir, 'rev-parse', 'HEAD'], { env })
          const after = headAfter.ok ? headAfter.stdout.trim() : ''
          if (after && after !== before) {
            committed = true
            actions.push({ action: 'commit_local', ok: true, message: `已在临时克隆中真实创建本地提交（HEAD ${before ? before.slice(0, 8) : '空仓库'} → ${after.slice(0, 8)}），未向远端推送。` })
            facts.push('git commit_local 真实探测通过')
          } else {
            actions.push({ action: 'commit_local', ok: false, message: '提交命令返回成功但 HEAD 未前进，提交未生效。' })
          }
        }
      }
    }
  }
  const cleaned = await removeDir(dir)
  items.push(
    ...(doEdit ? [{ action: 'edit_workspace', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '临时克隆目录已删除，无残留。' : `临时克隆目录删除失败，请手动删除：${scrub(cleaned.error, secret)}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
    ...(doCommit ? [{ action: 'commit_local', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? committed ? '本地提交只存在于临时克隆中，已随目录删除；未向远端推送任何提交。' : '未产生本地提交，临时克隆已删除。' : `临时克隆（可能含本地提交）清理失败，请手动删除：${dir}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
  )
  await pruneVerificationRoot(rootDir)
  return { actions, items, facts, summary: cleaned.ok
    ? 'Git 写入探测全部在临时克隆中完成并已清理；未向远端推送任何内容，源仓库历史不受影响。'
    : `Git 临时克隆清理失败，请手动删除残留目录：${dir}` }
}

async function verifySvnWrites(context) {
  const { resource, secret, rootDir, run, declared } = context
  const doEdit = declared.has('edit_workspace')
  const doCommit = declared.has('commit_local')
  const actions = []; const items = []; const facts = []
  const dir = join(rootDir, 'verification', `svn-${randomUUID()}`)
  const authArgs = []
  if (resource.auth?.method !== 'none') {
    if (resource.auth?.username) authArgs.push('--username', resource.auth.username)
    authArgs.push('--password-from-stdin')
  }
  const svn = (args, options = {}) => run('svn', [...args, '--non-interactive', ...authArgs], { input: secret || undefined, ...options })
  const checkout = await svn(['checkout', resource.locator, dir], { timeoutMs: 60000 })
  if (!checkout.ok) {
    const reason = brief(checkout.stderr || checkout.stdout, secret)
    if (doEdit) actions.push({ action: 'edit_workspace', ok: false, message: `SVN 检出失败，无法执行写入探测：${reason}` })
    if (doCommit) actions.push({ action: 'commit_local', ok: false, message: '前置检出失败，未执行提交。' })
    const cleaned = await removeDir(dir)
    items.push(
      ...(doEdit ? [{ action: 'edit_workspace', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '检出失败，未产生有效工作副本；临时目录已清理。' : `临时目录删除失败，请手动删除：${scrub(cleaned.error, secret)}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
      ...(doCommit ? [{ action: 'commit_local', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '未产生提交。' : `临时目录清理失败，请手动删除：${dir}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
    )
    await pruneVerificationRoot(rootDir)
    return { actions, items, facts, summary: cleaned.ok ? 'SVN 检出失败，未产生任何写入；临时目录已清理。' : `SVN 检出失败；临时目录清理失败，请手动删除：${dir}` }
  }
  const probeName = `dwm-write-verification-${randomUUID()}.txt`
  const probePath = join(dir, probeName)
  let probeWritten = false
  try {
    const content = `dev-worker-mesh write verification ${randomUUID()}`
    await writeFile(probePath, content, 'utf8')
    const readBack = await readFile(probePath, 'utf8')
    if (readBack !== content) throw new Error('探测文件读回内容不一致')
    probeWritten = true
    if (doEdit) {
      actions.push({ action: 'edit_workspace', ok: true, message: '已在临时工作副本中真实写入并读回探测文件。' })
      facts.push('svn edit_workspace 真实探测通过')
    }
  } catch (error) {
    if (doEdit) actions.push({ action: 'edit_workspace', ok: false, message: brief(error?.message || error, secret) })
  }
  let commitRevision = null
  let commitUnclear = false
  if (doCommit) {
    if (!probeWritten) {
      actions.push({ action: 'commit_local', ok: false, message: '前置修改失败，未执行提交。' })
    } else {
      const add = await svn(['add', probePath])
      if (!add.ok) {
        actions.push({ action: 'commit_local', ok: false, message: `svn add 失败，未提交：${brief(add.stderr || add.stdout, secret)}` })
      } else {
        const commit = await svn(['commit', probePath, '-m', `dev-worker-mesh write verification probe ${probeName}`], { timeoutMs: 60000 })
        if (!commit.ok) {
          commitUnclear = true
          actions.push({ action: 'commit_local', ok: false, message: `SVN 提交命令失败，提交结果可能不明确（可能已进入仓库历史），建议检查仓库历史：${brief(commit.stderr || commit.stdout, secret)}` })
        } else {
          commitRevision = parseSvnRevision(commit.stdout + '\n' + commit.stderr)
          if (!commitRevision) {
            const info = await run('svn', ['info', '--show-item', 'last-changed-revision', probePath, '--non-interactive'], {})
            const parsed = Number(String(info.stdout ?? '').trim())
            if (info.ok && Number.isInteger(parsed) && parsed > 0) commitRevision = parsed
          }
          if (commitRevision) {
            actions.push({ action: 'commit_local', ok: true, message: `已真实提交探测文件，修订 r${commitRevision}（只新增探测文件，未修改既有内容）。` })
            facts.push('svn commit_local 真实探测通过')
          } else {
            commitUnclear = true
            actions.push({ action: 'commit_local', ok: false, message: 'SVN 提交返回成功但未能解析提交修订号，请检查仓库历史确认探测提交。' })
          }
        }
      }
    }
  }
  let rollbackItem = null
  if (doCommit) {
    if (commitRevision) {
      const removal = await svn(['delete', probePath])
      if (!removal.ok) {
        rollbackItem = { action: 'commit_local', status: 'failed', message: `回滚删除失败：${brief(removal.stderr || removal.stdout, secret)}；探测文件仍在仓库修订 r${commitRevision} 中，请手动删除或回退。`, location: `${resource.locator}@r${commitRevision} 探测文件 ${probeName}`, manualActionRequired: true }
      } else {
        const removalCommit = await svn(['commit', probePath, '-m', `dev-worker-mesh write verification rollback probe ${probeName}`], { timeoutMs: 60000 })
        if (!removalCommit.ok) {
          rollbackItem = { action: 'commit_local', status: 'failed', message: `回滚删除提交失败：${brief(removalCommit.stderr || removalCommit.stdout, secret)}；探测文件仍在仓库修订 r${commitRevision} 中，请手动删除或回退该修订。`, location: `${resource.locator}@r${commitRevision} 探测文件 ${probeName}`, manualActionRequired: true }
        } else {
          const removedRevision = parseSvnRevision(removalCommit.stdout + '\n' + removalCommit.stderr)
          rollbackItem = { action: 'commit_local', status: 'residue', message: `探测提交修订 r${commitRevision} 仍永久保留在仓库历史中，无法从历史回滚；已在${removedRevision ? ` r${removedRevision} ` : ''}删除探测文件。`, location: `${resource.locator}@r${commitRevision} 探测文件 ${probeName}`, manualActionRequired: false }
        }
      }
    } else if (commitUnclear) {
      rollbackItem = { action: 'commit_local', status: 'failed', message: '提交结果不明确，无法确认探测提交是否进入仓库历史；请检查仓库历史，若探测文件已提交请手动删除或回退。', location: `${resource.locator} 探测文件 ${probeName}`, manualActionRequired: true }
    } else {
      rollbackItem = { action: 'commit_local', status: 'clean', message: '未产生提交，无需回滚。', location: '', manualActionRequired: false }
    }
  }
  const cleaned = await removeDir(dir)
  items.push(
    ...(doEdit ? [{ action: 'edit_workspace', status: cleaned.ok ? 'clean' : 'failed', message: cleaned.ok ? '临时工作副本已删除，无残留。' : `临时工作副本删除失败，请手动删除：${scrub(cleaned.error, secret)}`, location: cleaned.ok ? '' : dir, manualActionRequired: !cleaned.ok }] : []),
    ...(rollbackItem ? [rollbackItem] : []),
  )
  await pruneVerificationRoot(rootDir)
  const manualItems = items.filter(item => item.manualActionRequired)
  return { actions, items, facts, summary: manualItems.length
    ? `SVN 回滚或清理需要手动处理：${manualItems.map(item => item.message).join('；')}`
    : rollbackItem?.status === 'residue'
      ? `探测提交修订 r${commitRevision} 永久保留在仓库历史中，探测文件已通过删除提交清理；临时工作副本已删除。`
      : 'SVN 写入探测未产生仓库提交，临时工作副本已清理。' }
}
