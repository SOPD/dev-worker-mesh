export default {
  id: 'STATE-001',
  title: '容器重启后身份、凭据与任务保留',
  priority: 'P0',
  category: 'state',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-STATE-01'],
  purpose: '验证节点容器重启后身份、互联凭据、peers 和历史任务仍从数据卷恢复。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 接受 probe。'],
  steps: [
    '创建并等待首个 probe 成功，记录 c 的身份与 peers。',
    'podman restart c 并等待控制面恢复。',
    '核对 nodeId、互联口令、peers、历史远端任务。',
    'reconnectPeers 后提交新 probe。',
  ],
  expected: [
    '重启后 c 的 nodeId 与互联口令不变。',
    'c 的 peers（含对 b 的双向凭据）与历史远端任务保留。',
    '重连后新 probe 成功且摘要正确。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], acceptDecisionMs: 200 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const first = await lab.createTask('a', { title: 'STATE-001 首次探测', description: '重启前建立远端任务', workflow: 'probe', mode: 'network', probeReply: 'STATE-001-首次', offerTtlMs: 6000, taskDeadlineMs: 20000, maxHops: 2 })
    const firstTask = await lab.waitTask('a', first.taskId, { timeoutMs: 30000 })
    ctx.check('重启前探测成功', firstTask.status === 'succeeded', JSON.stringify(firstTask.error || null))
    const nodeIdBefore = lab.nodes.c.nodeId
    const linkTokenBefore = lab.nodes.c.linkToken
    await lab.nodes.c.restart()
    const identityAfter = await lab.nodes.c.fetchIdentity()
    ctx.check('重启后 nodeId 不变', identityAfter.nodeId === nodeIdBefore, String(identityAfter.nodeId))
    ctx.check('重启后互联口令不变', identityAfter.linkToken === linkTokenBefore)
    const snapAfter = await lab.getSnapshot('c')
    const peerB = (snapAfter.peers || []).find(peer => peer.nodeId === lab.nodes.b.nodeId)
    ctx.check('重启后 peers 保留', Boolean(peerB), JSON.stringify((snapAfter.peers || []).map(peer => peer.nodeId.slice(0, 8))))
    ctx.check('重启后双向凭据保留', Boolean(peerB && peerB.credentialConfigured && peerB.inboundCredentialConfigured), JSON.stringify(peerB ? { credentialConfigured: peerB.credentialConfigured, inboundCredentialConfigured: peerB.inboundCredentialConfigured } : null))
    const remoteAfter = (snapAfter.tasks || []).find(item => item.taskId === first.taskId)
    ctx.check('重启后历史远端任务保留', Boolean(remoteAfter && remoteAfter.status === 'succeeded'), JSON.stringify(remoteAfter ? { status: remoteAfter.status, origin: remoteAfter.origin } : null))
    for (const alias of ['a', 'b', 'c']) await lab.reconnectPeers(alias)
    const second = await lab.createTask('a', { title: 'STATE-001 重启后探测', description: '验证重连后路由仍可用', workflow: 'probe', mode: 'network', probeReply: 'STATE-001-重启后', offerTtlMs: 6000, taskDeadlineMs: 20000, maxHops: 2 })
    const secondTask = await lab.waitTask('a', second.taskId, { timeoutMs: 30000 })
    ctx.check('重启并重连后新探测成功', secondTask.status === 'succeeded' && secondTask.result?.summary === 'STATE-001-重启后', JSON.stringify({ status: secondTask.status, summary: secondTask.result?.summary }))
  },
}
