import { createHash } from 'node:crypto'

const NODE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const BLOOM_BITS = 16384
const BLOOM_BYTES = BLOOM_BITS / 8
const BLOOM_HASHES = 4
const BLOOM_VERSION = 1
const ID_LIMIT = 32
const BLOOM_ENCODED_LENGTH = Buffer.alloc(BLOOM_BYTES).toString('base64url').length
const HASH_DOMAIN = Buffer.from('dwm-seen-nodes-v1\0')
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

function canonicalNodeId(value) {
  const nodeId = String(value ?? '').trim().toLowerCase()
  return NODE_ID_RE.test(nodeId) ? nodeId : null
}

function positionsFor(nodeId) {
  const digest = createHash('sha256').update(HASH_DOMAIN).update(nodeId).digest()
  const positions = []
  for (let index = 0; index < BLOOM_HASHES; index++) positions.push(digest.readUInt32BE(index * 4) % BLOOM_BITS)
  return positions
}

function setNode(bits, nodeId) {
  for (const position of positionsFor(nodeId)) bits[position >>> 3] |= 1 << (position & 7)
}

function bloomFromIds(nodeIds) {
  const bits = Buffer.alloc(BLOOM_BYTES)
  for (const nodeId of nodeIds) setNode(bits, nodeId)
  return { kind: 'bloom', version: BLOOM_VERSION, bits: bits.toString('base64url') }
}

function exactFromIds(nodeIds) {
  return { kind: 'ids', nodeIds: [...new Set(nodeIds)].sort() }
}

function decodeBloomBits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.kind !== 'bloom' || value.version !== BLOOM_VERSION || typeof value.bits !== 'string') return null
  if (value.bits.length !== BLOOM_ENCODED_LENGTH || !BASE64URL_RE.test(value.bits)) return null
  const bits = Buffer.from(value.bits, 'base64url')
  if (bits.length !== BLOOM_BYTES || bits.toString('base64url') !== value.bits) return null
  return bits
}

function normalizeExactIds(value) {
  if (!Array.isArray(value) || !value.length) return null
  const nodeIds = new Set()
  for (const entry of value) {
    const nodeId = canonicalNodeId(entry)
    if (!nodeId) return null
    nodeIds.add(nodeId)
  }
  if (nodeIds.size > ID_LIMIT) return null
  return [...nodeIds].sort()
}

export function normalizeSeenNodes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.kind === 'ids') {
    const nodeIds = normalizeExactIds(value.nodeIds)
    return nodeIds ? exactFromIds(nodeIds) : null
  }
  if (value.kind === 'bloom') {
    const bits = decodeBloomBits(value)
    return bits ? { kind: 'bloom', version: BLOOM_VERSION, bits: bits.toString('base64url') } : null
  }
  return null
}

export function createSeenNodes(nodeIds) {
  if (!Array.isArray(nodeIds) || !nodeIds.length) throw new TypeError('传播过滤器至少需要一个节点')
  const normalized = []
  for (const entry of nodeIds) {
    const nodeId = canonicalNodeId(entry)
    if (!nodeId) throw new TypeError('传播过滤器节点 ID 无效')
    normalized.push(nodeId)
  }
  const unique = [...new Set(normalized)]
  return unique.length > ID_LIMIT ? bloomFromIds(unique) : exactFromIds(unique)
}

export function addSeenNodes(filter, nodeIds) {
  const current = normalizeSeenNodes(filter)
  if (!current) throw new TypeError('传播过滤器无效')
  if (!Array.isArray(nodeIds)) throw new TypeError('加入传播过滤器的节点列表无效')
  const additions = new Set()
  for (const entry of nodeIds) {
    const nodeId = canonicalNodeId(entry)
    if (!nodeId) throw new TypeError('传播过滤器节点 ID 无效')
    additions.add(nodeId)
  }
  if (!additions.size) return current
  if (current.kind === 'ids') {
    const combined = [...new Set([...current.nodeIds, ...additions])]
    return combined.length > ID_LIMIT ? bloomFromIds(combined) : exactFromIds(combined)
  }
  const bits = Buffer.from(current.bits, 'base64url')
  for (const nodeId of additions) setNode(bits, nodeId)
  return { kind: 'bloom', version: BLOOM_VERSION, bits: bits.toString('base64url') }
}

export function createSeenNodeMatcher(filter) {
  const current = normalizeSeenNodes(filter)
  if (!current) throw new TypeError('传播过滤器无效')
  if (current.kind === 'ids') {
    const nodeIds = new Set(current.nodeIds)
    return nodeId => {
      const canonical = canonicalNodeId(nodeId)
      return canonical ? nodeIds.has(canonical) : false
    }
  }
  const bits = Buffer.from(current.bits, 'base64url')
  return nodeId => {
    const canonical = canonicalNodeId(nodeId)
    return canonical ? positionsFor(canonical).every(position => (bits[position >>> 3] & (1 << (position & 7))) !== 0) : false
  }
}

export function hasSeenNode(filter, nodeId) {
  return createSeenNodeMatcher(filter)(nodeId)
}

export { BLOOM_BITS as SEEN_BLOOM_BITS, BLOOM_HASHES as SEEN_BLOOM_HASHES, ID_LIMIT as SEEN_ID_LIMIT }
