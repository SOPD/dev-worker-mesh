import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const SCHEMA_VERSION = 1

function xmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

export function buildJunit(cases, runDurationMs) {
  const failures = cases.filter(item => item.status !== 'pass').length
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="dwm-podman-lab" tests="${cases.length}" failures="${failures}" time="${(runDurationMs / 1000).toFixed(3)}">`,
    `  <testsuite name="podman-lab" tests="${cases.length}" failures="${failures}" skipped="0" time="${(runDurationMs / 1000).toFixed(3)}">`,
  ]
  for (const item of cases) {
    lines.push(`  <testcase classname="dwm.podman.lab" name="${xmlEscape(item.id)}" time="${((item.durationMs || 0) / 1000).toFixed(3)}">`)
    if (item.status !== 'pass') {
      const message = item.error?.message || '用例未通过'
      lines.push(`    <failure message="${xmlEscape(message)}"><![CDATA[${item.error?.stack || message}]]></failure>`)
    }
    lines.push('  </testcase>')
  }
  lines.push('  </testsuite>', '</testsuites>')
  return lines.join('\n') + '\n'
}

export function buildSummaryMd(report) {
  const env = report.environment
  const lines = [
    '# Podman 多节点组网测试报告',
    '',
    `- runId：${report.runId}`,
    `- 开始：${report.startedAt}，结束：${report.finishedAt}，总耗时：${report.summary.durationMs}ms`,
    `- 选择条件：suite=${report.selection.suite || '-'}，cases=${report.selection.caseIds?.join(',') || '-'}`,
    `- 结果：${report.summary.total} 例，通过 ${report.summary.passed}，失败 ${report.summary.failed}`,
    `- 节点镜像：${env.nodeImage}（基础镜像 ID ${env.baseImageId || '未知'}）`,
    `- Lab 镜像：${env.imageTag}（ID ${env.imageId || '未知'}，${env.imageCached ? '缓存复用' : '本次构建'}，构建 ${env.buildDurationMs || 0}ms）`,
    `- 源码指纹：${env.source?.aggregate || '-'}（文件 ${env.source?.fileCount ?? '-'} 个，git HEAD ${env.source?.gitHead || '-'}，dirty=${env.source?.gitDirty}）`,
    `- Podman：client ${env.podman?.client || '-'}，server ${env.podman?.server || '-'}`,
    `- 主机：${env.platform} Node ${env.node}`,
    `- 密钥兜底扫描：${report.secretScan?.clean ? '未发现泄漏' : '发现并已脱敏重写：' + (report.secretScan?.rewritten?.join(', ') || '-')}`,
    '',
    '| 用例 | 标题 | 优先级 | 状态 | 耗时 | 检查 |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  for (const item of report.cases) {
    const failed = item.checks.filter(check => !check.ok).length
    lines.push(`| ${item.id} | ${item.title} | ${item.priority} | ${item.status === 'pass' ? 'PASS' : 'FAIL'} | ${item.durationMs}ms | ${item.checks.length - failed}/${item.checks.length} |`)
  }
  lines.push('', '## 失败详情', '')
  const failedCases = report.cases.filter(item => item.status !== 'pass')
  if (!failedCases.length) lines.push('无。')
  for (const item of failedCases) {
    lines.push(`### ${item.id} ${item.title}`, '')
    lines.push('```', item.error?.stack || item.error?.message || '未知错误', '```', '')
    const failedChecks = item.checks.filter(check => !check.ok)
    if (failedChecks.length) {
      lines.push('失败检查：', '')
      for (const check of failedChecks) lines.push(`- ${check.name}：${check.detail}`)
      lines.push('')
    }
  }
  lines.push('## 清理与残留', '')
  for (const item of report.cases) {
    const cleanup = item.cleanup || {}
    lines.push(`- ${item.id}：keepLab=${Boolean(cleanup.kept)}，移除 容器${cleanup.removed?.containers?.length ?? 0} 卷${cleanup.removed?.volumes?.length ?? 0} 网络${cleanup.removed?.networks?.length ?? 0}；残留 ${JSON.stringify(cleanup.residuals || null)}`)
  }
  lines.push('')
  return lines.join('\n')
}

export async function scanForSecrets(reportDir, redactor) {
  const result = { clean: true, rewritten: [], checked: 0 }
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile()) {
        result.checked += 1
        const text = await readFile(full, 'utf8').catch(() => null)
        if (text === null) continue
        if (redactor.has(text)) {
          await writeFile(full, redactor.text(text), 'utf8')
          result.clean = false
          result.rewritten.push(full)
        }
      }
    }
  }
  await walk(reportDir)
  return result
}

export async function writeReport({ reportDir, report, redactor }) {
  await mkdir(reportDir, { recursive: true })
  await mkdir(join(reportDir, 'logs'), { recursive: true })
  const writeText = async (name, text) => writeFile(join(reportDir, name), redactor.text(text), 'utf8')
  await writeText('report.json', JSON.stringify(report, null, 2) + '\n')
  await writeText('junit.xml', buildJunit(report.cases, report.summary.durationMs))
  report.secretScan = await scanForSecrets(reportDir, redactor)
  await writeText('report.json', JSON.stringify(report, null, 2) + '\n')
  await writeText('summary.md', buildSummaryMd(report))
  return report
}

export { SCHEMA_VERSION }
