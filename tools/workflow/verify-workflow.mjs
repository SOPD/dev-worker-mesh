#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const WS_STATUS = {
  proposed: '待立项',
  active: '进行中',
  paused: '已暂停',
  blocked: '阻塞',
  review: '待验收',
  accepted: '已验收',
  cancelled: '已取消',
}
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3'])
const REQUIRED_WS_FIELDS = ['id', 'name', 'zhName', 'status', 'priority', 'domains', 'requirements', 'related', 'blockedBy', 'nextAction', 'resumeCondition', 'updatedAt']
const REQUIRED_SECTIONS = ['业务需求', '领域分析', '产品需求', '测试项目', '测试用例', '实现方案', '验证与验收']
const WS_ID_RE = /^WS-\d{3}$/
const REQ_PREFIX_RE = /^REQ-(\d{8})-(\d{3})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/
const DOMAIN_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TEST_FILE_RE = /[A-Za-z0-9_./-]+\.(?:test|spec)\.(?:mjs|js|cjs|mts|cts|ts|tsx|jsx)/g

function stripQuotes(value) {
  const trimmed = String(value).trim()
  if (trimmed.length >= 2 && ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) throw new Error('缺少 frontmatter')
  const data = {}
  let listKey = null
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item) {
      if (!listKey || !Array.isArray(data[listKey])) throw new Error(`列表项没有所属字段：${line.trim()}`)
      data[listKey].push(stripQuotes(item[1]))
      continue
    }
    const pair = /^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line)
    if (!pair) throw new Error(`无法解析 frontmatter 行：${line.trim()}`)
    const [, key, raw = ''] = pair
    const value = raw.trim()
    listKey = null
    if (value === '') {
      data[key] = []
      listKey = key
    } else if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim()
      data[key] = inner ? inner.split(',').map(stripQuotes).filter(Boolean) : []
    } else {
      data[key] = stripQuotes(value)
    }
  }
  return { data, body: text.slice(match[0].length) }
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
}

function isDate(value) {
  if (!DATE_RE.test(String(value))) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function tableCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function markdownSections(body) {
  const sections = new Map()
  const headings = []
  let current = null
  for (const line of body.split(/\r?\n/)) {
    const match = /^##\s+(.+?)\s*$/.exec(line)
    if (match) {
      current = match[1]
      headings.push(current)
      sections.set(current, [])
    } else if (current) {
      sections.get(current).push(line)
    }
  }
  return { headings, sections }
}

export function renderWorkstreamsIndex(metas) {
  const rows = [...metas].sort((a, b) => a.id.localeCompare(b.id)).map(meta => {
    const reqs = Array.isArray(meta.requirements) && meta.requirements.length ? meta.requirements.join(', ') : '—'
    const cells = [meta.id, meta.name, meta.zhName, WS_STATUS[meta.status] || meta.status, meta.priority, meta.nextAction, reqs]
      .map(value => String(value ?? '').replace(/\|/g, '\\|'))
    return `| ${cells.join(' | ')} |`
  })
  return [
    '# 专项工作索引',
    '',
    '> 本文件由 `npm run workstreams:index` 生成；不要手工编辑。',
    '',
    '| ID | 英文名 | 中文名 | 状态 | 优先级 | 下一步 | 关联需求 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| — | — | — | — | — | — | — |']),
    '',
  ].join('\n')
}

function collectWorkstreams(root) {
  const errors = []
  const metas = new Map()
  const directory = path.join(root, 'workstreams')
  if (!fs.existsSync(directory)) return { errors: ['workstreams/ 不存在'], metas }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'TEMPLATE') continue
    const prefix = `${entry.name}/`
    const files = fs.readdirSync(path.join(directory, entry.name), { withFileTypes: true })
    if (files.length !== 1 || files[0].name !== 'README.md' || !files[0].isFile()) {
      errors.push(`${prefix} 只能包含一个 README.md`)
      continue
    }
    let parsed
    try {
      parsed = parseFrontmatter(readText(path.join(directory, entry.name, 'README.md')))
    } catch (error) {
      errors.push(`${prefix}README.md：${error.message}`)
      continue
    }
    const meta = parsed.data
    for (const field of REQUIRED_WS_FIELDS) if (!(field in meta)) errors.push(`${prefix}README.md 缺少字段 ${field}`)
    if (!WS_ID_RE.test(String(meta.id ?? ''))) errors.push(`${prefix} ID 无效：${meta.id ?? ''}`)
    for (const field of ['domains', 'requirements', 'related', 'blockedBy']) {
      if (!Array.isArray(meta[field])) errors.push(`${prefix} ${field} 必须是数组`)
    }
    if (!(meta.status in WS_STATUS)) errors.push(`${prefix} status 无效：${meta.status ?? ''}`)
    if (!PRIORITIES.has(meta.priority)) errors.push(`${prefix} priority 无效：${meta.priority ?? ''}`)
    if (!isDate(meta.updatedAt)) errors.push(`${prefix} updatedAt 必须是有效 YYYY-MM-DD`)
    if (typeof meta.nextAction !== 'string' || !meta.nextAction.trim()) errors.push(`${prefix} nextAction 不能为空`)
    if (typeof meta.resumeCondition !== 'string') errors.push(`${prefix} resumeCondition 必须是字符串`)
    if (!Array.isArray(meta.domains) || meta.domains.length === 0) {
      if (Array.isArray(meta.domains)) errors.push(`${prefix} domains 不能为空`)
    } else {
      for (const domain of meta.domains) {
        if (!DOMAIN_RE.test(domain)) errors.push(`${prefix} 非法领域名：${domain}`)
        else if (!fs.existsSync(path.join(root, 'specs', domain, 'README.md'))) errors.push(`${prefix} 领域不存在：specs/${domain}/README.md`)
      }
    }
    if (Array.isArray(meta.requirements)) {
      for (const requirement of meta.requirements) {
        if (!/^specs\/[a-z0-9]+(?:-[a-z0-9]+)*\/requirements\/REQ-\d{8}-\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(requirement)) {
          errors.push(`${prefix} requirements 路径无效：${requirement}`)
        } else if (!fs.existsSync(path.join(root, requirement))) errors.push(`${prefix} 引用的需求不存在：${requirement}`)
      }
    }
    const expectedName = `${meta.id}-${meta.name}-${meta.zhName}`
    if (entry.name !== expectedName) errors.push(`${prefix} 目录名应为 ${expectedName}`)
    for (const heading of ['目标与范围', '当前状态', '交接记录']) {
      if (!parsed.body.includes(`## ${heading}`)) errors.push(`${prefix}README.md 缺少章节：${heading}`)
    }
    if (meta.id) {
      if (metas.has(meta.id)) errors.push(`${prefix} 重复专项 ID：${meta.id}`)
      metas.set(meta.id, meta)
    }
  }
  for (const meta of metas.values()) {
    for (const field of ['blockedBy', 'related']) {
      if (!Array.isArray(meta[field])) continue
      for (const ref of meta[field]) {
        if (WS_ID_RE.test(ref)) {
          if (!metas.has(ref)) errors.push(`WS ${meta.id} ${field} 引用不存在的专项：${ref}`)
        } else if (field === 'related' && !fs.existsSync(path.join(root, ref))) {
          errors.push(`WS ${meta.id} related 引用不存在的文件：${ref}`)
        }
      }
    }
  }
  return { errors, metas }
}

export function writeWorkstreamsIndex(root = ROOT) {
  const { errors, metas } = collectWorkstreams(root)
  if (errors.length) return { errors, metas, path: null }
  const target = path.join(root, 'workstreams', 'INDEX.md')
  fs.writeFileSync(target, renderWorkstreamsIndex([...metas.values()]), 'utf8')
  return { errors: [], metas, path: target }
}

export function validateWorkstreams(root = ROOT) {
  const { errors, metas } = collectWorkstreams(root)
  const target = path.join(root, 'workstreams', 'INDEX.md')
  if (!fs.existsSync(target)) {
    errors.push('workstreams/INDEX.md 不存在，请运行 npm run workstreams:index')
  } else if (readText(target).replace(/\r\n/g, '\n').trimEnd() !== renderWorkstreamsIndex([...metas.values()]).trimEnd()) {
    errors.push('workstreams/INDEX.md 与专项元数据不一致，请运行 npm run workstreams:index')
  }
  return { errors, metas }
}

function validateRequirement(root, domain, fileName, workstreamIds) {
  const errors = []
  const prefix = `specs/${domain}/requirements/${fileName}`
  const fileMatch = REQ_PREFIX_RE.exec(fileName)
  if (!fileMatch) return [`${prefix} 文件名不符合 REQ-YYYYMMDD-NNN-<slug>.md`]
  let parsed
  try {
    parsed = parseFrontmatter(readText(path.join(root, 'specs', domain, 'requirements', fileName)))
  } catch (error) {
    return [`${prefix}：${error.message}`]
  }
  const { data: meta, body } = parsed
  const id = `REQ-${fileMatch[1]}-${fileMatch[2]}`
  if (meta.id !== id) errors.push(`${prefix} frontmatter id 应为 ${id}`)
  if (typeof meta.title !== 'string' || !meta.title.trim()) errors.push(`${prefix} title 不能为空`)
  if (meta.domain !== domain) errors.push(`${prefix} domain 应为 ${domain}`)
  if (!['standard', 'light'].includes(meta.mode)) errors.push(`${prefix} mode 无效`)
  if (!['feature', 'fix', 'refactor'].includes(meta.type)) errors.push(`${prefix} type 无效`)
  if (!['draft', 'planned', 'implementing', 'verified'].includes(meta.status)) errors.push(`${prefix} status 无效`)
  if (!['true', 'false'].includes(String(meta.realAcceptanceRequired))) errors.push(`${prefix} realAcceptanceRequired 必须是 true 或 false`)
  if (meta.workstream !== undefined && meta.workstream !== '') {
    if (!WS_ID_RE.test(String(meta.workstream)) || !workstreamIds.has(meta.workstream)) errors.push(`${prefix} workstream 引用不存在：${meta.workstream}`)
  }
  const { headings, sections } = markdownSections(body)
  if (headings.length !== REQUIRED_SECTIONS.length || headings.some((heading, index) => heading !== REQUIRED_SECTIONS[index])) {
    errors.push(`${prefix} 必须且只能按顺序包含七章：${REQUIRED_SECTIONS.join('、')}`)
    return errors
  }
  const product = sections.get('产品需求').join('\n')
  const prs = new Set([...product.matchAll(/\bPR-\d+\b/g)].map(match => match[0]))
  if (!prs.size) errors.push(`${prefix} 产品需求缺少 PR-n`)
  const tiIds = new Set()
  const tiSources = new Set()
  for (const line of sections.get('测试项目')) {
    if (!line.trim().startsWith('|')) continue
    const cells = tableCells(line)
    if (!/^TI-\d+$/.test(cells[0] || '')) continue
    if (tiIds.has(cells[0])) errors.push(`${prefix} 重复测试项目：${cells[0]}`)
    tiIds.add(cells[0])
    const refs = [...(cells[1] || '').matchAll(/\bPR-\d+\b/g)].map(match => match[0])
    if (!refs.length) errors.push(`${prefix} ${cells[0]} 缺少来源 PR`)
    for (const ref of refs) {
      tiSources.add(ref)
      if (!prs.has(ref)) errors.push(`${prefix} ${cells[0]} 引用了不存在的 ${ref}`)
    }
  }
  if (!tiIds.size) errors.push(`${prefix} 测试项目缺少 TI-n 表格行`)
  for (const pr of prs) if (!tiSources.has(pr)) errors.push(`${prefix} ${pr} 未被任何 TI 引用`)
  const tcIds = new Set()
  const tcSources = new Set()
  for (const line of sections.get('测试用例')) {
    if (!line.trim().startsWith('|')) continue
    const cells = tableCells(line)
    if (!/^TC-\d+$/.test(cells[0] || '')) continue
    if (tcIds.has(cells[0])) errors.push(`${prefix} 重复测试用例：${cells[0]}`)
    tcIds.add(cells[0])
    const refs = [...(cells[1] || '').matchAll(/\b(?:TI|PR)-\d+\b/g)].map(match => match[0])
    if (!refs.length) errors.push(`${prefix} ${cells[0]} 缺少来源 TI/PR`)
    for (const ref of refs) {
      tcSources.add(ref)
      if (ref.startsWith('TI-') && !tiIds.has(ref)) errors.push(`${prefix} ${cells[0]} 引用了不存在的 ${ref}`)
      if (ref.startsWith('PR-') && !prs.has(ref)) errors.push(`${prefix} ${cells[0]} 引用了不存在的 ${ref}`)
    }
    const testFiles = [...(cells[cells.length - 1] || '').matchAll(TEST_FILE_RE)].map(match => match[0])
    if (!testFiles.length) errors.push(`${prefix} ${cells[0]} 未绑定测试文件`)
    for (const testFile of testFiles) {
      const resolved = path.resolve(root, testFile)
      const relative = path.relative(root, resolved)
      if (relative.startsWith('..') || path.isAbsolute(relative)) errors.push(`${prefix} ${cells[0]} 测试路径越界：${testFile}`)
      else if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) errors.push(`${prefix} ${cells[0]} 测试文件不存在：${testFile}`)
    }
  }
  if (!tcIds.size) errors.push(`${prefix} 测试用例缺少 TC-n 表格行`)
  for (const ti of tiIds) if (!tcSources.has(ti)) errors.push(`${prefix} ${ti} 未被任何 TC 引用`)
  return errors
}

export function validateSpecs(root = ROOT) {
  const errors = []
  const specsDir = path.join(root, 'specs')
  if (!fs.existsSync(path.join(specsDir, 'README.md'))) return { errors: ['specs/README.md 不存在'], requirements: 0 }
  if (!fs.existsSync(specsDir)) return { errors, requirements: 0 }
  const wsIds = new Set()
  const wsDir = path.join(root, 'workstreams')
  if (fs.existsSync(wsDir)) {
    for (const entry of fs.readdirSync(wsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && WS_ID_RE.test(entry.name.slice(0, 6))) wsIds.add(entry.name.slice(0, 6))
    }
  }
  let requirements = 0
  for (const entry of fs.readdirSync(specsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const domain = entry.name
    if (!DOMAIN_RE.test(domain)) {
      errors.push(`specs/${domain} 领域名无效`)
      continue
    }
    const domainReadme = path.join(specsDir, domain, 'README.md')
    if (!fs.existsSync(domainReadme)) {
      errors.push(`specs/${domain}/README.md 不存在`)
      continue
    }
    const domainText = readText(domainReadme)
    const reqDir = path.join(specsDir, domain, 'requirements')
    if (!fs.existsSync(reqDir)) continue
    for (const item of fs.readdirSync(reqDir, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith('.md')) continue
      requirements++
      const fileErrors = validateRequirement(root, domain, item.name, wsIds)
      errors.push(...fileErrors)
      const match = /^(REQ-\d{8}-\d{3})-/.exec(item.name)
      if (match && !fileErrors.length && !domainText.includes(match[1])) {
        errors.push(`specs/${domain}/README.md 未索引需求 ${match[1]}`)
      }
    }
  }
  return { errors, requirements }
}

export function validateWorkflow(root = ROOT) {
  const specs = validateSpecs(root)
  const workstreams = validateWorkstreams(root)
  return { errors: [...specs.errors, ...workstreams.errors], requirements: specs.requirements, workstreams: workstreams.metas.size }
}

function main() {
  if (process.argv.includes('--write-index')) {
    const result = writeWorkstreamsIndex(ROOT)
    if (result.errors.length) {
      for (const error of result.errors) console.error(`✗ ${error}`)
      process.exitCode = 1
      return
    }
    console.log(`updated workstreams/INDEX.md (${result.metas.size} workstreams)`)
    return
  }
  const result = validateWorkflow(ROOT)
  if (result.errors.length) {
    for (const error of result.errors) console.error(`✗ ${error}`)
    process.exitCode = 1
    return
  }
  console.log(`workflow OK: ${result.requirements} REQs, ${result.workstreams} workstreams`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
