import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPodman } from './lib/podman.mjs'
import { createRedactor } from './lib/redact.mjs'
import { ensureNodeImage, resolveNodeImage } from './lib/image.mjs'
import { createLab } from './lib/lab.mjs'
import { createCheckCollector } from './lib/assert.mjs'
import { SCHEMA_VERSION, writeReport } from './lib/report.mjs'
import { formatCatalog, formatList, selectCases } from './lib/cases.mjs'
import { allCases } from './cases/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const activeLabs = new Set()

function usage() {
  return [
    '用法：node testbed/podman/run.mjs [选项]',
    '',
    '选项：',
    '  --suite <smoke|regression|full>   按套件选择用例（默认 full）',
    '  --case <id>[,<id>...]             按用例 ID 选择，可重复',
    '  --list                            列出全部用例',
    '  --catalog                         输出用例目录 Markdown',
    '  --report-dir <dir>                报告目录（默认 os.tmpdir()/dwm-podman-lab/<runId>）',
    '  --node-image <image>              基础镜像（默认 node:lts-alpine，可用 DWM_LAB_NODE_IMAGE 覆盖）',
    '  --rebuild                         忽略镜像缓存强制重建',
    '  --verbose                         输出 podman 命令与 Lab 细节',
    '  --keep-lab                        用例结束后保留容器/卷/网络以便排查',
  ].join('\n')
}

function parseArgs(argv) {
  const options = { suite: 'full', caseIds: [], reportDir: null, nodeImage: null, rebuild: false, verbose: false, keepLab: false, list: false, catalog: false, help: false }
  const takeValue = (arg, index) => {
    const eq = arg.indexOf('=')
    if (eq >= 0) return { value: arg.slice(eq + 1), next: index }
    return { value: argv[index + 1], next: index + 1 }
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') options.list = true
    else if (arg === '--catalog') options.catalog = true
    else if (arg === '--rebuild') options.rebuild = true
    else if (arg === '--verbose') options.verbose = true
    else if (arg === '--keep-lab') options.keepLab = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--suite') { const taken = takeValue(arg, i); options.suite = taken.value; i = taken.next }
    else if (arg.startsWith('--suite=')) options.suite = arg.slice('--suite='.length)
    else if (arg === '--case') { const taken = takeValue(arg, i); options.caseIds.push(...String(taken.value).split(',').map(x => x.trim()).filter(Boolean)); i = taken.next }
    else if (arg.startsWith('--case=')) options.caseIds.push(...arg.slice('--case='.length).split(',').map(x => x.trim()).filter(Boolean))
    else if (arg === '--report-dir') { const taken = takeValue(arg, i); options.reportDir = taken.value; i = taken.next }
    else if (arg.startsWith('--report-dir=')) options.reportDir = arg.slice('--report-dir='.length)
    else if (arg === '--node-image') { const taken = takeValue(arg, i); options.nodeImage = taken.value; i = taken.next }
    else if (arg.startsWith('--node-image=')) options.nodeImage = arg.slice('--node-image='.length)
    else throw Object.assign(new Error('未知参数：' + arg), { code: 'BAD_ARG' })
  }
  return options
}

function makeRunId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z?$/, '')
  return 'r' + stamp + '-' + randomBytes(2).toString('hex')
}

async function writeInfraReport({ reportDir, report, redactor, message }) {
  report.finishedAt = new Date().toISOString()
  report.infraError = { message: redactor.text(message) }
  report.summary.failed = report.summary.total
  try { await writeReport({ reportDir, report, redactor }) } catch { }
  console.error(redactor.text('[lab] 基础设施失败：' + message))
  console.error('[lab] 报告目录：' + reportDir)
}

function cleanupFailures(cleanup) {
  const results = Array.isArray(cleanup?.all) ? cleanup.all : cleanup ? [cleanup] : []
  const problems = []
  for (const item of results) {
    if (!item) continue
    if (item.error) problems.push('清理异常：' + item.error)
    if (item.kept) continue
    for (const kind of ['containers', 'volumes', 'networks']) {
      for (const entry of item.removed?.[kind] || []) if (String(entry).includes('清理失败')) problems.push(String(entry))
    }
    if (item.residuals?.error) problems.push('残留核查失败：' + item.residuals.error)
    for (const kind of ['containers', 'volumes', 'networks']) {
      const entries = item.residuals?.[kind]
      if (Array.isArray(entries) && entries.length) problems.push('残留 ' + kind + '：' + entries.join(','))
    }
  }
  return [...new Set(problems)]
}

async function runCase({ item, podman, imageTag, redactor, options, log, reportDir, runId }) {
  const startedAt = Date.now()
  const collector = createCheckCollector()
  const driverLines = []
  const labs = []
  const logDir = join(reportDir, 'logs', item.id)
  await mkdir(logDir, { recursive: true })
  const ctx = {
    runId,
    caseId: item.id,
    imageTag,
    options,
    metrics: {},
    check: collector.check,
    record: collector.record,
    info(message) { driverLines.push('[' + new Date().toISOString() + '] ' + message) },
    async createLab(spec) {
      const lab = await createLab({ podman, runId, caseId: item.id, imageTag, redactor, logDir, verbose: options.verbose, log, nodes: spec.nodes || {}, links: spec.links || [] })
      labs.push(lab)
      activeLabs.add(lab)
      return lab
    },
  }
  let status = 'pass'
  let error = null
  let cleanup = null
  try {
    await item.run(ctx)
  } catch (caught) {
    status = 'fail'
    error = { message: redactor.text(String(caught?.message || caught)), stack: redactor.text(String(caught?.stack || caught)) }
  } finally {
    const results = []
    for (const lab of labs) {
      try { results.push(await lab.cleanup(options.keepLab)) } catch (caught) { results.push({ error: redactor.text(String(caught?.message || caught)) }) }
      activeLabs.delete(lab)
    }
    cleanup = results.length === 1 ? results[0] : { all: results }
  }
  if (!options.keepLab) {
    const problems = cleanupFailures(cleanup)
    if (problems.length) {
      status = 'fail'
      const message = '清理/残留检查失败：' + problems.join('；')
      error = error
        ? { message: error.message + '；' + message, stack: (error.stack || '') + '\n' + message }
        : { message, stack: message }
      driverLines.push('[' + new Date().toISOString() + '] ' + message)
    }
  }
  await writeFile(join(logDir, 'driver.log'), redactor.text(driverLines.join('\n') + '\n'), 'utf8').catch(() => {})
  return {
    id: item.id, title: item.title, priority: item.priority, category: item.category,
    suites: item.suites, requirements: item.requirements,
    metadata: { purpose: item.purpose, preconditions: item.preconditions, steps: item.steps, expected: item.expected },
    status, durationMs: Date.now() - startedAt,
    checks: collector.checks.map(check => ({ ...check, detail: redactor.text(check.detail) })),
    checkSummary: collector.summary(),
    metrics: ctx.metrics,
    error, cleanup,
  }
}

async function main() {
  let options
  try { options = parseArgs(process.argv.slice(2)) } catch (error) { console.error(error.message); console.error(usage()); return 2 }
  if (options.help) { console.log(usage()); return 0 }
  if (options.list) { console.log(formatList(allCases)); return 0 }
  if (options.catalog) { console.log(formatCatalog(allCases, { generatedAt: new Date().toISOString() })); return 0 }
  if (!['smoke', 'regression', 'full'].includes(options.suite)) { console.error('无效套件：' + options.suite); return 2 }
  let selected
  try { selected = selectCases(allCases, { suite: options.caseIds.length ? null : options.suite, caseIds: options.caseIds }) }
  catch (error) { console.error(error.message); return 2 }
  if (!selected.length) { console.error('没有选中的用例'); return 2 }

  const runId = makeRunId()
  const reportDir = options.reportDir ? resolve(options.reportDir) : join(tmpdir(), 'dwm-podman-lab', runId)
  await mkdir(reportDir, { recursive: true })
  const redactor = createRedactor()
  const podman = createPodman({ verbose: options.verbose, onCommand: args => { if (options.verbose) console.error('[podman] ' + args.join(' ')) } })
  const log = message => { if (options.verbose) console.error(redactor.text(message)) }
  console.error('[lab] runId=' + runId)
  console.error('[lab] 报告目录：' + reportDir)

  const report = {
    schemaVersion: SCHEMA_VERSION, runId,
    startedAt: new Date().toISOString(), finishedAt: null,
    selection: { suite: options.caseIds.length ? null : options.suite, caseIds: options.caseIds, selected: selected.map(item => item.id) },
    environment: { platform: process.platform, node: process.version, reportDir, keepLab: options.keepLab, repoRoot: REPO_ROOT },
    source: null,
    summary: { total: selected.length, passed: 0, failed: 0, durationMs: 0 },
    cases: [],
  }

  try { report.environment.podman = await podman.version() }
  catch (error) { await writeInfraReport({ reportDir, report, redactor, message: 'podman 不可用：' + error.message }); return 2 }

  const nodeImage = await resolveNodeImage(options)
  report.environment.nodeImage = nodeImage
  try {
    const image = await ensureNodeImage({ podman, repoRoot: REPO_ROOT, runId, nodeImage, rebuild: options.rebuild, verbose: options.verbose, log })
    report.environment.source = image.fingerprint
    report.environment.imageTag = image.tag
    report.environment.imageId = image.imageId
    report.environment.baseImageId = image.baseImageId
    report.environment.imageCached = image.cached
    report.environment.buildDurationMs = image.buildDurationMs
    console.error('[lab] 镜像 ' + image.tag + ' 就绪（' + (image.cached ? '缓存复用' : '本次构建 ' + image.buildDurationMs + 'ms') + '）')
  } catch (error) {
    await writeInfraReport({ reportDir, report, redactor, message: '镜像构建失败：' + error.message })
    return 2
  }

  const runStarted = Date.now()
  for (const item of selected) {
    console.error('[lab] 运行 ' + item.id + '：' + item.title)
    const record = await runCase({ item, podman, imageTag: report.environment.imageTag, redactor, options, log, reportDir, runId })
    report.cases.push(record)
    const failedChecks = record.checks.filter(check => !check.ok).length
    console.log('[' + (record.status === 'pass' ? 'PASS' : 'FAIL') + '] ' + item.id + ' ' + item.title + '（' + (record.durationMs / 1000).toFixed(1) + 's，检查 ' + (record.checks.length - failedChecks) + '/' + record.checks.length + '）')
    if (record.status !== 'pass') console.log(redactor.text('       原因：' + (record.error?.message || '未知')))
  }

  report.summary.durationMs = Date.now() - runStarted
  report.summary.passed = report.cases.filter(item => item.status === 'pass').length
  report.summary.failed = report.cases.filter(item => item.status !== 'pass').length
  report.finishedAt = new Date().toISOString()
  await writeReport({ reportDir, report, redactor })
  console.log('[lab] 汇总：' + report.summary.total + ' 例，通过 ' + report.summary.passed + '，失败 ' + report.summary.failed + '，总耗时 ' + (report.summary.durationMs / 1000).toFixed(1) + 's')
  console.log('[lab] 报告：' + reportDir)
  if (report.secretScan && !report.secretScan.clean) console.log('[lab] 警告：报告扫描发现密钥并已脱敏重写：' + report.secretScan.rewritten.join(', '))
  return report.summary.failed === 0 ? 0 : 1
}

process.on('SIGINT', () => {
  console.error('[lab] 收到中断，正在清理 Lab 资源…')
  void (async () => {
    for (const lab of [...activeLabs]) { try { await lab.cleanup(false) } catch { } }
    process.exit(130)
  })()
  setTimeout(() => process.exit(130), 30000).unref()
})

main().then(code => { process.exitCode = code }).catch(error => { console.error(error?.stack || error); process.exitCode = 2 })
