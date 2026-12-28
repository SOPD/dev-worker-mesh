export default {
  id: 'ROUTE-001',
  title: '单跳网络 probe 成功、直达回源与动态 peer',
  priority: 'P0',
  category: 'route',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-ROUTE-01'],
  purpose: '验证任务由源节点固定广播到全部关联节点，经传播过滤器转发到达唯一候选，候选直连源节点接受并回传，源节点形成动态 peer。',
  preconditions: ['chain3：a-b、b-c 双向关联；仅 c 接受 probe；b 不接受 probe 并按传播过滤器转发。'],
  steps: [
    'a 创建 mode=network 的 probe 任务，指定 probeReply，任务总寿命 taskDeadlineMs=20s；a 的节点级遴选窗口 selectionMs=300ms。',
    '等待任务终态并核对结果。',
    '检查 c 的远端任务、b 的任务缺席、a 的动态 peer。',
  ],
  expected: [
    '源任务 succeeded，摘要等于指定 probeReply。',
    '任务被授予 c；c 存在该远端任务且 succeeded。',
    'b 没有该任务；a 的 peers 含 c 且 source=dynamic。',
    '任务视图不含任何 TokenHash 字段。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const reply = 'ROUTE-001-OK'
    const created = await lab.createTask('a', {
      title: '跨节点链式探测 ROUTE-001',
      description: '验证 A-B-C 三节点链式广播与直连回源',
      workflow: 'probe', mode: 'network', probeReply: reply,
      taskDeadlineMs: 20000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 30000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    ctx.check('摘要为指定探测回复', task.result?.summary === reply, String(task.result?.summary))
    ctx.check('任务被授予 c', task.attempt?.grantedNodeId === lab.nodes.c.nodeId, String(task.attempt?.grantedNodeId))
    const snapC = await lab.getSnapshot('c')
    const remoteC = snapC.tasks.find(item => item.taskId === created.taskId)
    ctx.check('c 存在该远端任务且成功', Boolean(remoteC && remoteC.origin === 'remote' && remoteC.status === 'succeeded'), JSON.stringify(remoteC ? { status: remoteC.status, origin: remoteC.origin } : null))
    const snapB = await lab.getSnapshot('b')
    ctx.check('b 没有该任务', !snapB.tasks.some(item => item.taskId === created.taskId))
    const snapA = await lab.getSnapshot('a')
    const dynamicC = snapA.peers.find(peer => peer.nodeId === lab.nodes.c.nodeId)
    ctx.check('a 动态学得 c 直接 peer', dynamicC?.source === 'dynamic', JSON.stringify(dynamicC?.source ?? null))
    ctx.check('任务视图不含 TokenHash', !JSON.stringify(task).includes('TokenHash'))
  },
}
