import { cp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computeSourceFingerprint } from './fingerprint.mjs'

const DEFAULT_NODE_IMAGE = 'node:lts-alpine'

function envNodeImage() {
  const fromEnv = String(process.env.DWM_LAB_NODE_IMAGE || '').trim()
  return fromEnv || DEFAULT_NODE_IMAGE
}

export async function resolveNodeImage(options = {}) {
  return String(options.nodeImage || envNodeImage() || DEFAULT_NODE_IMAGE).trim()
}

export async function stageBuildContext({ repoRoot, runId, verbose = false }) {
  const stagingRoot = join(tmpdir(), `dwm-podman-${runId}`)
  const contextDir = join(stagingRoot, 'context')
  await rm(stagingRoot, { recursive: true, force: true })
  await mkdir(join(contextDir, 'node'), { recursive: true })
  await cp(join(repoRoot, 'package.json'), join(contextDir, 'package.json'))
  await cp(join(repoRoot, 'lib'), join(contextDir, 'lib'), { recursive: true })
  await cp(join(repoRoot, 'testbed', 'podman', 'node', 'agent.mjs'), join(contextDir, 'node', 'agent.mjs'))
  await cp(join(repoRoot, 'testbed', 'podman', 'node', 'Containerfile'), join(contextDir, 'node', 'Containerfile'))
  if (verbose) process.stderr.write(`[lab] 构建上下文暂存于 ${contextDir}\n`)
  return { stagingRoot, contextDir }
}

export async function ensureNodeImage({ podman, repoRoot, runId, nodeImage, rebuild = false, verbose = false, log }) {
  const fingerprint = await computeSourceFingerprint(repoRoot)
  const tag = `dwm-lab-node:${fingerprint.short}`
  const baseImageId = await podman.imageInspectId(nodeImage).catch(() => null)
  const existing = await podman.imageExists(tag)
  const startedAt = Date.now()
  if (existing && !rebuild) {
    const imageId = await podman.imageInspectId(tag)
    log?.(`[lab] 复用已缓存镜像 ${tag} (${imageId})`)
    return { tag, imageId, cached: true, fingerprint, baseImageId, buildDurationMs: 0, buildLog: null }
  }
  const { stagingRoot, contextDir } = await stageBuildContext({ repoRoot, runId, verbose })
  try {
    log?.(`[lab] 构建镜像 ${tag}（基础镜像 ${nodeImage}，指纹 ${fingerprint.short}）`)
    const result = await podman.build({ tag, nodeImage, contextDir, containerfile: join(contextDir, 'node', 'Containerfile') })
    const imageId = await podman.imageInspectId(tag)
    return {
      tag, imageId, cached: false, fingerprint, baseImageId,
      buildDurationMs: Date.now() - startedAt,
      buildLog: (result.stdout + '\n' + result.stderr).slice(-20000),
    }
  } finally {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
  }
}
