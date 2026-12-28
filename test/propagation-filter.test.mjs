import test from 'node:test'
import assert from 'node:assert/strict'
import { computeBroadcastTargets } from '../lib/node-service.mjs'
import {
  SEEN_BLOOM_BITS,
  SEEN_BLOOM_HASHES,
  SEEN_ID_LIMIT,
  addSeenNodes,
  createSeenNodes,
  hasSeenNode,
  normalizeSeenNodes,
} from '../lib/propagation-filter.mjs'

function nodeId(index) {
  return '00000000-0000-4000-8000-' + index.toString(16).padStart(12, '0')
}

test('精确列表在阈值内保持精确，超过阈值后转换为固定大小布隆过滤器', () => {
  const entries = Array.from({ length: SEEN_ID_LIMIT }, (_, index) => nodeId(index))
  const exact = createSeenNodes([...entries, entries[0].toUpperCase()])
  assert.equal(exact.kind, 'ids')
  assert.deepEqual(exact.nodeIds, [...entries].sort())
  assert.equal(SEEN_ID_LIMIT, 32)
  for (const entry of entries) assert.equal(hasSeenNode(exact, entry), true)

  const added = nodeId(32)
  const bloom = addSeenNodes(exact, [added])
  assert.equal(bloom.kind, 'bloom')
  assert.equal(bloom.version, 1)
  assert.equal(Buffer.from(bloom.bits, 'base64url').length, SEEN_BLOOM_BITS / 8)
  assert.equal(SEEN_BLOOM_BITS, 16384)
  assert.equal(SEEN_BLOOM_HASHES, 4)
  for (const entry of [...entries, added]) assert.equal(hasSeenNode(bloom, entry), true)
  assert.equal(hasSeenNode(bloom, nodeId(33)), false)
})

test('一千个节点的布隆过滤器保持固定编码大小并无假阴性', () => {
  const entries = Array.from({ length: 1000 }, (_, index) => nodeId(index))
  const bloom = createSeenNodes(entries)
  assert.equal(bloom.kind, 'bloom')
  for (const entry of entries) assert.equal(hasSeenNode(bloom, entry), true)
  assert.ok(Buffer.byteLength(JSON.stringify({ seenNodes: bloom })) < 3000)

  const added = nodeId(1000)
  const enlarged = addSeenNodes(bloom, [added])
  assert.equal(enlarged.bits.length, bloom.bits.length)
  for (const entry of [...entries, added]) assert.equal(hasSeenNode(enlarged, entry), true)
  assert.deepEqual(normalizeSeenNodes(JSON.parse(JSON.stringify(enlarged))), enlarged)
})

test('传播过滤器拒绝空值、超长精确列表、无效节点和不合法布隆位图', () => {
  assert.equal(normalizeSeenNodes(null), null)
  assert.equal(normalizeSeenNodes({ kind: 'ids', nodeIds: [] }), null)
  assert.equal(normalizeSeenNodes({ kind: 'ids', nodeIds: [nodeId(0), 'not-a-uuid'] }), null)
  assert.equal(normalizeSeenNodes({ kind: 'ids', nodeIds: Array.from({ length: SEEN_ID_LIMIT + 1 }, (_, index) => nodeId(index)) }), null)
  assert.equal(normalizeSeenNodes({ kind: 'bloom', version: 2, bits: 'A'.repeat(2731) }), null)
  assert.equal(normalizeSeenNodes({ kind: 'bloom', version: 1, bits: 'not-valid*' }), null)
  assert.equal(normalizeSeenNodes({ kind: 'bloom', version: 1, bits: 'AAAA' }), null)
  assert.equal(normalizeSeenNodes({ kind: 'other', nodeIds: [nodeId(0)] }), null)
  assert.deepEqual(normalizeSeenNodes({ kind: 'ids', nodeIds: [nodeId(0).toUpperCase()] }).nodeIds, [nodeId(0)])
})

test('布隆过滤器的假阳性会使未见节点被跳过，转发目标计算直接反映该代价', () => {
  const entries = Array.from({ length: 1000 }, (_, index) => nodeId(index))
  const bloom = createSeenNodes(entries)
  let falsePositive = ''
  for (let index = 100000; index < 200000; index++) {
    const candidate = nodeId(index)
    if (hasSeenNode(bloom, candidate)) { falsePositive = candidate; break }
  }
  assert.notEqual(falsePositive, '')
  let unseen = ''
  for (let index = 200000; index < 300000; index++) {
    const candidate = nodeId(index)
    if (!hasSeenNode(bloom, candidate)) { unseen = candidate; break }
  }
  assert.notEqual(unseen, '')
  const peers = [
    { nodeId: falsePositive, baseUrl: 'http://127.0.0.1:1' },
    { nodeId: unseen, baseUrl: 'http://127.0.0.1:2' },
  ]
  assert.deepEqual(computeBroadcastTargets(peers, bloom).map(peer => peer.nodeId), [unseen])
})
