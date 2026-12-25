import { randomUUID } from 'node:crypto'
import { randomToken } from './helpers.mjs'

export default {
  id: 'AUTH-001',
  title: '未授权节点请求被拒绝',
  priority: 'P0',
  category: 'auth',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-AUTH-01'],
  purpose: '验证未授权节点请求在读取业务内容前被拒绝，且响应不会泄露凭据或内部错误。',
  preconditions: ['创建 a、b 两个节点（不关联）。'],
  steps: [
    '经 b 的宿主机发布端口请求 identity：无凭据、随机错误 Bearer、b 对端的互联口令。',
    '用错误互联口令向 b 发起 peers/join。',
    '核对状态码、错误码与安全头。',
  ],
  expected: [
    '所有未授权请求均 401 且错误码 NODE_AUTH_INVALID。',
    '401 响应带 x-content-type-options: nosniff 与 cache-control: no-store。',
    '断言详情不回显任何有效凭据。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({ nodes: { a: { acceptWorkflows: [] }, b: { acceptWorkflows: [] } } })
    const noAuth = await lab.protocolFetch('b', '/api/node/v1/identity')
    ctx.check('无凭据 identity 返回 401', noAuth.status === 401, 'status=' + noAuth.status)
    ctx.check('401 带 nosniff 与 no-store', noAuth.headers.get('x-content-type-options') === 'nosniff' && noAuth.headers.get('cache-control') === 'no-store', JSON.stringify({ nosniff: noAuth.headers.get('x-content-type-options'), store: noAuth.headers.get('cache-control') }))
    const noAuthBody = await noAuth.json().catch(() => ({}))
    ctx.check('identity 401 错误码 NODE_AUTH_INVALID', noAuthBody?.error?.code === 'NODE_AUTH_INVALID', JSON.stringify(noAuthBody?.error || null))
    const wrongAuth = await lab.protocolFetch('b', '/api/node/v1/identity', { headers: { authorization: 'Bearer ' + randomToken() } })
    ctx.check('随机错误凭据 identity 返回 401', wrongAuth.status === 401, 'status=' + wrongAuth.status)
    const impersonate = await lab.protocolFetch('b', '/api/node/v1/identity', { headers: { authorization: 'Bearer ' + lab.nodes.a.linkToken } })
    ctx.check('互联口令冒充节点凭据返回 401', impersonate.status === 401, 'status=' + impersonate.status)
    const impersonateText = await impersonate.text().catch(() => '')
    ctx.check('401 响应不回显互联口令', !impersonateText.includes(lab.nodes.a.linkToken))
    const joinBody = JSON.stringify({ nodeId: randomUUID(), baseUrl: lab.nodes.a.internalUrl, peerToken: randomToken() })
    const badJoin = await lab.protocolFetch('b', '/api/node/v1/peers/join', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + randomToken() }, body: joinBody })
    ctx.check('错误互联口令 peers/join 返回 401', badJoin.status === 401, 'status=' + badJoin.status)
    const badJoinBody = await badJoin.json().catch(() => ({}))
    ctx.check('peers/join 401 错误码 NODE_AUTH_INVALID', badJoinBody?.error?.code === 'NODE_AUTH_INVALID', JSON.stringify(badJoinBody?.error || null))
    const snapB = await lab.getSnapshot('b')
    ctx.check('未授权请求未写入 peer', (snapB.peers || []).length === 0, JSON.stringify((snapB.peers || []).map(peer => peer.nodeId)))
  },
}
