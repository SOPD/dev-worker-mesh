export default {
  id: 'FAULT-002',
  title: '中间节点断网时结构化失败并重连恢复',
  priority: 'P1',
  category: 'fault',
  suites: ['full'],
  requirements: ['REQ-FAULT-02'],
  purpose: '验证仅有 a-b 关联的链式拓扑中，中间节点断网会阻断到 c 的邀请；恢复后离线标记不阻止有地址的关联节点继续作为广播目标，路由恢复工作。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 接受 probe；断网前不执行为 a 建立 c 直达 peer 的多跳任务；a 的遴选窗口 selectionMs=200ms。'],
  steps: [
    '确认 a 只关联 b，b 同时关联 a 与 c。',
    'podman network disconnect b 后提交短 taskDeadlineMs（5s 总寿命）的 probe。',
    '对 a 执行 reconnectPeers 使 b 在 a 视图中标记离线，再将 b 重新接入网络（必要时 restart 恢复端口发布）。',
    '不对 a 重连 peers，直接提交新 probe，验证离线标记不阻止广播投递且 A-B-C 链路恢复。',
  ],
  expected: [
    '断网前 a 没有到 c 的动态直达 peer。',
    '断网期任务 failed 且错误码 NO_CANDIDATE_CONNECTED。',
    'a 视图将 b 标记为离线（online=false 且记录 lastError）。',
    'c 没有断网期任务。',
    'a 未重连 peers 时视图仍显示 b 离线，但新 probe 仍成功且被授予 c（广播不按 online 过滤）。',
    '最终 reconnectPeers 后 a 视图恢复 b 在线。',
  ],
  notes: [
    '成功的多跳 probe 会让 a 动态学得 c 直达 peer；断网前先跑 A-B-C 会绕过 b，测得的不是中间节点断网。',
    'Podman 网络断开同时失效 DNS 别名与宿主机端口转发；若恢复后控制端口不可达，用例会自动 restart 节点容器以重建端口发布，并在 driver.log 记录。',
    '广播目标只按地址与路由历史计算，不按 online 过滤；online 标记仅由 reconnectPeers/testPeer 更新。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 200 },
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
    const duringOutage = await lab.createTask('a', { title: 'FAULT-002 断网期探测', description: 'b 断网期间任务应失败', workflow: 'probe', mode: 'network', probeReply: '不应执行', taskDeadlineMs: 5000 })
    const outageTask = await lab.waitTask('a', duringOutage.taskId, { timeoutMs: 20000 })
    ctx.check('断网期任务失败', outageTask.status === 'failed', JSON.stringify(outageTask.error || null))
    ctx.check('错误码 NO_CANDIDATE_CONNECTED', outageTask.error?.code === 'NO_CANDIDATE_CONNECTED', String(outageTask.error?.code))
    await lab.reconnectPeers('a')
    const offlineView = await lab.getSnapshot('a')
    const peerBOffline = (offlineView.peers || []).find(peer => peer.nodeId === lab.nodes.b.nodeId)
    ctx.check('a 视图将 b 标记为离线', Boolean(peerBOffline && peerBOffline.online === false && peerBOffline.lastError), JSON.stringify(peerBOffline ? { online: peerBOffline.online, lastError: peerBOffline.lastError } : null))
    await lab.nodes.b.reconnect()
    let healthy = true
    try { await lab.nodes.b.waitForHealth(15000) } catch (error) { healthy = false; ctx.info('b 重连后控制端口未恢复：' + String(error?.message || error) + '，执行容器重启') }
    if (!healthy) await lab.nodes.b.restart()
    const staleView = await lab.getSnapshot('a')
    const peerBStale = (staleView.peers || []).find(peer => peer.nodeId === lab.nodes.b.nodeId)
    ctx.check('未重连 peers 时 a 视图仍显示 b 离线', Boolean(peerBStale && peerBStale.online === false), JSON.stringify(peerBStale ? { online: peerBStale.online } : null))
    const snapC = await lab.getSnapshot('c')
    ctx.check('c 没有断网期任务', !(snapC.tasks || []).some(item => item.taskId === duringOutage.taskId), JSON.stringify((snapC.tasks || []).map(item => item.taskId.slice(0, 8))))
    const after = await lab.createTask('a', { title: 'FAULT-002 恢复后探测', description: '验证离线标记不阻止广播投递与 A-B-C 链路恢复', workflow: 'probe', mode: 'network', probeReply: 'FAULT-002-恢复', taskDeadlineMs: 20000 })
    const afterTask = await lab.waitTask('a', after.taskId, { timeoutMs: 30000 })
    ctx.check('离线标记未阻止恢复后探测成功', afterTask.status === 'succeeded', JSON.stringify(afterTask.error || null))
    ctx.check('恢复后任务授予 c', afterTask.attempt?.grantedNodeId === lab.nodes.c.nodeId, String(afterTask.attempt?.grantedNodeId))
    for (const alias of ['a', 'b', 'c']) await lab.reconnectPeers(alias)
    const finalA = await lab.getSnapshot('a')
    const peerBFinal = (finalA.peers || []).find(peer => peer.nodeId === lab.nodes.b.nodeId)
    ctx.check('最终 reconnectPeers 后 a 视图恢复 b 在线', Boolean(peerBFinal && peerBFinal.online === true), JSON.stringify(peerBFinal ? { online: peerBFinal.online } : null))
  },
}
