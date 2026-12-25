export default {
  id: 'FAULT-002',
  title: '中间节点断网时结构化失败并重连恢复',
  priority: 'P1',
  category: 'fault',
  suites: ['full'],
  requirements: ['REQ-FAULT-02'],
  purpose: '验证仅有 a-b 关联的链式拓扑中，中间节点断网会阻断到 c 的邀请，恢复并重连后路由继续工作。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 接受 probe；断网前不执行为 a 建立 c 直达 peer 的多跳任务。'],
  steps: [
    '确认 a 只关联 b，b 同时关联 a 与 c。',
    'podman network disconnect b 后提交短 offerTtlMs 的 probe。',
    '将 b 重新接入网络（必要时 restart 恢复端口发布）并重连 peers。',
    '提交新 probe 验证 A-B-C 链路恢复。',
  ],
  expected: [
    '断网前 a 没有到 c 的动态直达 peer。',
    '断网期任务 failed 且错误码 NO_CANDIDATE_CONNECTED。',
    'c 没有断网期任务。',
    '恢复后新 probe 成功。',
  ],
  notes: [
    '成功的多跳 probe 会让 a 动态学得 c 直达 peer；断网前先跑 A-B-C 会绕过 b，测得的不是中间节点断网。',
    'Podman 网络断开同时失效 DNS 别名与宿主机端口转发；若恢复后控制端口不可达，用例会自动 restart 节点容器以重建端口发布，并在 driver.log 记录。',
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
    const initialA = await lab.getSnapshot('a')
    ctx.check('断网前 a 只关联 b', initialA.peers.length === 1 && initialA.peers[0].nodeId === lab.nodes.b.nodeId, JSON.stringify(initialA.peers.map(peer => peer.nodeId)))
    ctx.check('断网前 a 没有 c 的直达 peer', !initialA.peers.some(peer => peer.nodeId === lab.nodes.c.nodeId), JSON.stringify(initialA.peers.map(peer => peer.nodeId)))
    const initialB = await lab.getSnapshot('b')
    ctx.check('断网前 b 同时关联 a 与 c', initialB.peers.length === 2 && initialB.peers.some(peer => peer.nodeId === lab.nodes.a.nodeId) && initialB.peers.some(peer => peer.nodeId === lab.nodes.c.nodeId), JSON.stringify(initialB.peers.map(peer => peer.nodeId)))
    await lab.nodes.b.disconnect()
    ctx.info('已将 b 从 Podman 网络断开（DNS 别名与宿主机端口转发同时失效）')
    const duringOutage = await lab.createTask('a', { title: 'FAULT-002 断网期探测', description: 'b 断网期间任务应失败', workflow: 'probe', mode: 'network', probeReply: '不应执行', offerTtlMs: 800, taskDeadlineMs: 5000, maxHops: 2 })
    const outageTask = await lab.waitTask('a', duringOutage.taskId, { timeoutMs: 20000 })
    ctx.check('断网期任务失败', outageTask.status === 'failed', JSON.stringify(outageTask.error || null))
    ctx.check('错误码 NO_CANDIDATE_CONNECTED', outageTask.error?.code === 'NO_CANDIDATE_CONNECTED', String(outageTask.error?.code))
    await lab.nodes.b.reconnect()
    let healthy = true
    try { await lab.nodes.b.waitForHealth(15000) } catch (error) { healthy = false; ctx.info('b 重连后控制端口未恢复：' + String(error?.message || error) + '，执行容器重启') }
    if (!healthy) await lab.nodes.b.restart()
    for (const alias of ['a', 'b', 'c']) await lab.reconnectPeers(alias)
    const snapC = await lab.getSnapshot('c')
    ctx.check('c 没有断网期任务', !(snapC.tasks || []).some(item => item.taskId === duringOutage.taskId), JSON.stringify((snapC.tasks || []).map(item => item.taskId.slice(0, 8))))
    const after = await lab.createTask('a', { title: 'FAULT-002 恢复后探测', description: '验证 A-B-C 链路恢复', workflow: 'probe', mode: 'network', probeReply: 'FAULT-002-恢复', offerTtlMs: 6000, taskDeadlineMs: 20000, maxHops: 2 })
    const afterTask = await lab.waitTask('a', after.taskId, { timeoutMs: 30000 })
    ctx.check('恢复后 A-B-C 探测成功', afterTask.status === 'succeeded', JSON.stringify(afterTask.error || null))
    ctx.check('恢复后任务授予 c', afterTask.attempt?.grantedNodeId === lab.nodes.c.nodeId, String(afterTask.attempt?.grantedNodeId))
  },
}
