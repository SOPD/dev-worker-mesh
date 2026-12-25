export default {
  id: 'ROUTE-002',
  title: '四节点链 maxHops 恰好到达',
  priority: 'P1',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-ROUTE-01'],
  purpose: '验证多跳转发遵守 maxHops，源任务恰好到达第四跳且候选可执行。',
  preconditions: ['chain4：a-b、b-c、c-d 双向关联；仅 d 接受 probe。'],
  steps: [
    'a 创建 probe 任务，maxHops=3。',
    '等待终态并核对授予与远端任务分布。',
  ],
  expected: [
    '源任务 succeeded 且被授予 d。',
    'd 存在该远端任务；b、c 没有该任务。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], acceptDecisionMs: 200 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: [] },
        d: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c'], ['c', 'd']],
    })
    const reply = 'ROUTE-002-好'
    const created = await lab.createTask('a', {
      title: '四节点链式探测 ROUTE-002',
      description: '验证 maxHops=3 恰好到达第四个节点',
      workflow: 'probe', mode: 'network', probeReply: reply,
      offerTtlMs: 8000, taskDeadlineMs: 25000, maxHops: 3,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 35000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    ctx.check('任务被授予 d', task.attempt?.grantedNodeId === lab.nodes.d.nodeId, String(task.attempt?.grantedNodeId))
    const snapD = await lab.getSnapshot('d')
    const remoteD = snapD.tasks.find(item => item.taskId === created.taskId)
    ctx.check('d 存在该远端任务', Boolean(remoteD && remoteD.origin === 'remote' && remoteD.status === 'succeeded'), JSON.stringify(remoteD ? { status: remoteD.status } : null))
    for (const alias of ['b', 'c']) {
      const snap = await lab.getSnapshot(alias)
      ctx.check(`${alias} 没有该任务`, !snap.tasks.some(item => item.taskId === created.taskId))
    }
  },
}
