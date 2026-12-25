export default {
  id: 'ROUTE-004',
  title: 'fan3 两候选竞争时只执行一次',
  priority: 'P0',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-ROUTE-02'],
  purpose: '验证遴选窗口内多个候选并发接受时仅一个获得任务，其余被明确拒绝，不重复执行。',
  preconditions: ['fan3：a-b、a-c 双向关联；b、c 均接受 probe；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    'a 创建 probe 任务（遴选窗口 selectionMs=300ms 由 a 节点配置提供，窗口内接受排队，窗口结束唯一授予）。',
    '等待终态并核对授予节点。',
    '统计 b、c 的远端任务总数。',
  ],
  expected: [
    '源任务 succeeded，授予节点为 b 或 c 之一。',
    'b、c 中恰有一个节点存在该远端任务且 succeeded。',
    'b、c 远端任务总数为 1。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: ['probe'] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['a', 'c']],
    })
    const reply = 'ROUTE-004-好'
    const created = await lab.createTask('a', {
      title: '并发竞争探测 ROUTE-004',
      description: '验证多候选竞争时唯一授予',
      workflow: 'probe', mode: 'network', probeReply: reply,
      taskDeadlineMs: 20000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 30000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    ctx.check('摘要正确', task.result?.summary === reply, String(task.result?.summary))
    const granted = task.attempt?.grantedNodeId
    ctx.check('授予节点为 b 或 c', granted === lab.nodes.b.nodeId || granted === lab.nodes.c.nodeId, String(granted))
    const snapB = await lab.getSnapshot('b')
    const snapC = await lab.getSnapshot('c')
    const remoteB = snapB.tasks.filter(item => item.origin === 'remote')
    const remoteC = snapC.tasks.filter(item => item.origin === 'remote')
    ctx.check('b/c 远端任务总数为 1', remoteB.length + remoteC.length === 1, `b=${remoteB.length} c=${remoteC.length}`)
    const holder = remoteB.length === 1 ? 'b' : 'c'
    const held = remoteB.length === 1 ? remoteB[0] : remoteC[0]
    ctx.check('持有任务的节点即授予节点且成功', held?.taskId === created.taskId && held.status === 'succeeded' && granted === (holder === 'b' ? lab.nodes.b.nodeId : lab.nodes.c.nodeId), JSON.stringify(held ? { taskId: held.taskId, status: held.status } : null))
  },
}
