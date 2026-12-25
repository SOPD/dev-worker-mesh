import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { runProcess } from './podman.mjs'

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await listFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

async function gitInfo(repoRoot) {
  const head = await runProcess('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { timeoutMs: 15000 })
  const status = await runProcess('git', ['-C', repoRoot, 'status', '--porcelain'], { timeoutMs: 30000 })
  return {
    head: head.exitCode === 0 ? head.stdout.trim() : null,
    dirty: status.exitCode === 0 ? status.stdout.trim().length > 0 : null,
  }
}

export async function computeSourceFingerprint(repoRoot) {
  const targets = ['package.json', join('lib'), join('testbed', 'podman', 'node', 'agent.mjs'), join('testbed', 'podman', 'node', 'Containerfile')]
  const files = new Map()
  for (const target of targets) {
    const full = join(repoRoot, target)
    let info
    try { info = await stat(full) } catch { continue }
    const paths = info.isDirectory() ? await listFiles(full) : [full]
    for (const path of paths) {
      const data = await readFile(path)
      files.set(relative(repoRoot, path).split(sep).join('/'), createHash('sha256').update(data).digest('hex'))
    }
  }
  const sorted = [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  const aggregate = createHash('sha256').update(sorted.map(([path, hash]) => `${path} ${hash}`).join('\n')).digest('hex')
  const git = await gitInfo(repoRoot)
  return { aggregate, short: aggregate.slice(0, 12), files: Object.fromEntries(sorted), gitHead: git.head, gitDirty: git.dirty, fileCount: sorted.length }
}
