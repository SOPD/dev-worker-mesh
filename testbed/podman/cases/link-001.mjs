import { randomToken } from './helpers.mjs'

export default {
  id: 'LINK-001',
  title: '双节点互联建立与非法请求拒绝',
  priority: 'P0',
  category: 'link',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-LINK-01'],
  purpose: '验证两个未关联节点通过互联口令建立双向关联，并拒绝错误口令、自关联和非法地址。',
  preconditions: ['创建包含 a、b 两个节点的 Lab，初始均无 peers。'],
  steps: [
    '检查双方初始 peers 为空。',
    '用随机错误互联口令从 a 向 b 发起关联。',
    '用 a 自己的地址与口令向 a 发起自关联。',
    '分别用空地址与 ftp 地址发起关联。',
    '确认失败尝试未留下 peer 记录。',
    '用正确口令双向关联并核对双方 peersView。',
  ],
  expected: [
    '错误互联口令返回 PEER_AUTH_FAILED（401）。',
    '自关联返回 SELF_PEER。',
    '空地址与非 http 地址返回 BAD_PEER_URL。',
    '失败尝试后双方 peers 仍为空。',
    '关联成功后双方互见 peer，credentialConfigured 与 inboundCredentialConfigured 均为真。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({ nodes: { a: { acceptWorkflows: [] }, b: { acceptWorkflows: [] } } })
    const snapA0 = await lab.getSnapshot('a')
    const snapB0 = await lab.getSnapshot('b')
    ctx.check('a 初始 peers 为空', snapA0.peers.length === 0, JSON.stringify(snapA0.peers))
    ctx.check('b 初始 peers 为空', snapB0.peers.length === 0, JSON.stringify(snapB0.peers))
    const wrong = await lab.expectControlError('a', '/lab/peers', { baseUrl: lab.nodes.b.internalUrl, linkToken: randomToken() })
    ctx.check('错误互联口令被拒绝', wrong?.code === 'PEER_AUTH_FAILED' && wrong?.status === 401, JSON.stringify(wrong))
    const self = await lab.expectControlError('a', '/lab/peers', { baseUrl: lab.nodes.a.internalUrl, linkToken: lab.nodes.a.linkToken })
    ctx.check('自关联被拒绝', self?.code === 'SELF_PEER', JSON.stringify(self))
    const emptyUrl = await lab.expectControlError('a', '/lab/peers', { baseUrl: '', linkToken: randomToken() })
    ctx.check('空地址被拒绝', emptyUrl?.code === 'BAD_PEER_URL', JSON.stringify(emptyUrl))
    const badScheme = await lab.expectControlError('a', '/lab/peers', { baseUrl: 'ftp://node-b:8657', linkToken: randomToken() })
    ctx.check('非 http 地址被拒绝', badScheme?.code === 'BAD_PEER_URL', JSON.stringify(badScheme))
    const afterFailed = await lab.getSnapshot('a')
    ctx.check('失败尝试后 a peers 仍为空', afterFailed.peers.length === 0, JSON.stringify(afterFailed.peers))
    await lab.link('a', 'b')
    const snapA = await lab.getSnapshot('a')
    const snapB = await lab.getSnapshot('b')
    const peerB = snapA.peers.find(peer => peer.nodeId === lab.nodes.b.nodeId)
    ctx.check('a 视图包含 b 且双向凭据已配置', Boolean(peerB && peerB.credentialConfigured && peerB.inboundCredentialConfigured && peerB.online === true), JSON.stringify(peerB || null))
    const peerA = snapB.peers.find(peer => peer.nodeId === lab.nodes.a.nodeId)
    ctx.check('b 视图包含 a 且双向凭据已配置', Boolean(peerA && peerA.credentialConfigured && peerA.inboundCredentialConfigured && peerA.online === true), JSON.stringify(peerA || null))
  },
}
