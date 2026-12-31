import { isIP } from 'node:net'
import { isUuid } from './access-policy.mjs'
import { normalizeTaskPromptTemplate } from './task-prompt-template.mjs'
import { nowIso } from './util.mjs'

const DISCOVERY_NAME_LIMIT = 120
const DISCOVERY_DESCRIPTION_LIMIT = 1000
const DISCOVERY_GENERATED_AT_LIMIT = 64
const DISCOVERY_WORKFLOW_NAME_LIMIT = 160
const DISCOVERY_WORKFLOW_DESCRIPTION_LIMIT = 4000
const DISCOVERY_WORKFLOW_LIMIT = 200

function ipv6Groups(text) {
  const parseSide = side => {
    if (!side) return []
    const groups = []
    for (const part of side.split(':')) {
      if (part.includes('.')) {
        if (isIP(part) !== 4) return null
        const octets = part.split('.').map(Number)
        groups.push(((octets[0] << 8 | octets[1]) >>> 0).toString(16).padStart(4, '0'))
        groups.push(((octets[2] << 8 | octets[3]) >>> 0).toString(16).padStart(4, '0'))
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null
      groups.push(part.padStart(4, '0'))
    }
    return groups
  }
  const doubleColon = text.indexOf('::')
  if (doubleColon >= 0) {
    if (text.indexOf('::', doubleColon + 1) >= 0) return null
    const left = parseSide(text.slice(0, doubleColon))
    const right = parseSide(text.slice(doubleColon + 2))
    if (!left || !right) return null
    const missing = 8 - left.length - right.length
    if (missing < 0) return null
    return [...left, ...Array(missing).fill('0000'), ...right]
  }
  const groups = parseSide(text)
  if (!groups || groups.length !== 8) return null
  return groups
}

function formatIpv6Group(group) { return group.replace(/^0+(?=[0-9a-f])/, '') }

function compressIpv6(groups) {
  let bestStart = -1; let bestLength = 0; let start = -1; let length = 0
  for (let index = 0; index < 8; index++) {
    if (groups[index] === '0000') {
      if (start < 0) { start = index; length = 1 } else length++
      if (length > bestLength) { bestStart = start; bestLength = length }
    } else { start = -1; length = 0 }
  }
  const shown = groups.map(formatIpv6Group)
  if (bestLength < 2) return shown.join(':')
  if (bestStart === 0 && bestLength === 8) return '::'
  const left = shown.slice(0, bestStart).join(':')
  const right = shown.slice(bestStart + bestLength).join(':')
  if (bestStart === 0) return '::' + right
  if (bestStart + bestLength === 8) return left + '::'
  return left + '::' + right
}

export function normalizeIp(value) {
  let text = String(value ?? '').trim()
  if (!text) return null
  if (text.startsWith('[')) {
    const end = text.indexOf(']')
    if (end < 0 || text.slice(end + 1) !== '') return null
    text = text.slice(1, end)
  } else if (text.includes(']') || text.includes('/')) return null
  const zone = text.indexOf('%')
  if (zone >= 0) text = text.slice(0, zone)
  if (!text || /\s/.test(text) || text.includes('@')) return null
  const lower = text.toLowerCase()
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower)
  if (mapped && isIP(mapped[1]) === 4) return mapped[1]
  const version = isIP(text)
  if (version === 4) return text
  if (version !== 6) return null
  const groups = ipv6Groups(lower)
  if (!groups) return null
  if (groups.slice(0, 5).every(group => group === '0000') && groups[5] === 'ffff') {
    const high = parseInt(groups[6], 16)
    const low = parseInt(groups[7], 16)
    const ipv4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
    if (isIP(ipv4) === 4) return ipv4
  }
  return compressIpv6(groups)
}

export function normalizeBlockTarget(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const kind = source.kind
  if (kind !== 'ip' && kind !== 'nodeId') return null
  const raw = typeof source.value === 'string' ? source.value.trim() : ''
  if (!raw) return null
  if (kind === 'ip') {
    const ip = normalizeIp(raw)
    return ip ? { kind, value: ip } : null
  }
  if (!isUuid(raw)) return null
  return { kind, value: raw.toLowerCase() }
}

export function normalizeBlockEntries(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const entries = []
  const seen = new Set()
  for (const item of Array.isArray(source.entries) ? source.entries : []) {
    const target = normalizeBlockTarget(item)
    if (!target) continue
    const key = `${target.kind}:${target.value}`
    if (seen.has(key)) continue
    seen.add(key)
    const createdAt = typeof item?.createdAt === 'string' && item.createdAt.trim() ? item.createdAt.trim() : nowIso()
    entries.push({ kind: target.kind, value: target.value, createdAt: createdAt.slice(0, 64) })
  }
  return { schemaVersion: 1, entries }
}

function discoveryBaseUrl(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '')
  if (!text) return ''
  try {
    const parsed = new URL(text)
    if (!['http:', 'https:'].includes(parsed.protocol)) return ''
    if (parsed.username || parsed.password) return ''
    return parsed.toString().replace(/\/+$/, '')
  } catch { return '' }
}

export function normalizeDiscovery(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : null
  if (!source) return null
  const nodeId = String(source.nodeId ?? '').trim().toLowerCase()
  if (!isUuid(nodeId)) return null
  const protocolVersion = Number(source.protocolVersion)
  if (!Number.isInteger(protocolVersion) || protocolVersion < 1) return null
  const workflows = []
  for (const item of Array.isArray(source.workflows) ? source.workflows : []) {
    if (workflows.length >= DISCOVERY_WORKFLOW_LIMIT) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, DISCOVERY_WORKFLOW_NAME_LIMIT) : ''
    if (!name) continue
    const revision = Number(item.revision)
    workflows.push({
      name,
      description: typeof item.description === 'string' ? item.description.trim().slice(0, DISCOVERY_WORKFLOW_DESCRIPTION_LIMIT) : '',
      revision: Number.isFinite(revision) && revision >= 0 ? Math.floor(revision) : 0,
      selfChecked: item.selfChecked === true,
      taskPromptTemplate: normalizeTaskPromptTemplate(item.taskPromptTemplate),
    })
  }
  return {
    nodeId,
    name: typeof source.name === 'string' ? source.name.trim().slice(0, DISCOVERY_NAME_LIMIT) : '',
    description: typeof source.description === 'string' ? source.description.trim().slice(0, DISCOVERY_DESCRIPTION_LIMIT) : '',
    baseUrl: discoveryBaseUrl(source.baseUrl),
    protocolVersion,
    workflows,
    generatedAt: typeof source.generatedAt === 'string' ? source.generatedAt.trim().slice(0, DISCOVERY_GENERATED_AT_LIMIT) : '',
  }
}
