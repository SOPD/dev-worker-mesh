import { randomUUID } from 'node:crypto'
import { randomToken } from './helpers.mjs'

export default {
  id: 'AUTH-002',
  title: '请求体限制与错误 JSON 处理',
  priority: 'P1',
  category: 'auth',
  suites: ['full'],
  requirements: ['REQ-AUTH-02'],
  purpose: '验证有效互联凭据下的请求体大小限制和错误 JSON 处理，且不产生 peer 记录。',
  preconditions: ['创建 b 节点；互联口令仅保存在驱动进程内存中。'],
  steps: [
    '用 b 的有效互联口令发送超过 1MiB 的 peers/join JSON。',
    '用同一凭据发送非法 JSON。',
    '核对状态码、错误码、peer 数量与响应文本。',
  ],
  expected: [
    '超大请求体返回 413 且错误码 BODY_TOO_LARGE。',
    '非法 JSON 返回 400 且错误码 BAD_JSON。',
    'b 的 peers 保持为空；响应文本不含互联口令原值。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({ nodes: { b: { acceptWorkflows: [] } } })
    const linkToken = lab.nodes.b.linkToken
    const bigBody = JSON.stringify({ nodeId: randomUUID(), baseUrl: 'http://node-a:8657', peerToken: randomToken(), padding: 'x'.repeat(1024 * 1024 + 64) })
    let bigStatus = null
    let bigText = ''
    let bigError = null
    try {
      const response = await fetch(lab.nodes.b.nodeUrl + '/api/node/v1/peers/join', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + linkToken }, body: bigBody, signal: AbortSignal.timeout(30000) })
      bigStatus = response.status
      bigText = await response.text()
    } catch (error) { bigError = String(error?.message || error) }
    ctx.check('超过 1MiB 请求返回 413', bigStatus === 413, bigStatus === null ? 'fetch 失败：' + bigError : 'status=' + bigStatus)
    let bigParsed = {}
    try { bigParsed = JSON.parse(bigText) } catch { }
    ctx.check('413 错误码 BODY_TOO_LARGE', bigParsed?.error?.code === 'BODY_TOO_LARGE', JSON.stringify(bigParsed?.error || null))
    let badStatus = null
    let badText = ''
    try {
      const response = await fetch(lab.nodes.b.nodeUrl + '/api/node/v1/peers/join', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + linkToken }, body: '{invalid', signal: AbortSignal.timeout(30000) })
      badStatus = response.status
      badText = await response.text()
    } catch (error) { bigError = bigError || String(error?.message || error) }
    ctx.check('非法 JSON 返回 400', badStatus === 400, 'status=' + badStatus)
    let badParsed = {}
    try { badParsed = JSON.parse(badText) } catch { }
    ctx.check('400 错误码 BAD_JSON', badParsed?.error?.code === 'BAD_JSON', JSON.stringify(badParsed?.error || null))
    const snap = await lab.getSnapshot('b')
    ctx.check('两次失败均未写入 peer', (snap.peers || []).length === 0, JSON.stringify((snap.peers || []).map(peer => peer.nodeId)))
    ctx.check('响应文本不含互联口令原值', !bigText.includes(linkToken) && !badText.includes(linkToken))
  },
}
