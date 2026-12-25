export default {
  id: 'ROUTE-005',
  title: '远端执行失败时错误回传且不自动重试',
  priority: 'P1',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-ROUTE-04'],
  purpose: '验证远端执行失败时失败状态和错误被回传源节点，且源任务不会自动重试。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 接受 fail 工作流；a、b 不接受任何工作流；a 的遴选窗口 selectionMs=200ms。'],
  steps: [
    '记录 a 的初始任务数量。',
    'a 创建 workflow=fail 的 network 任务（任务总寿命 taskDeadlineMs=20s）。',
    '等待终态并核对 a、c 的任务状态与错误码。',
  ],
  expected: [
    '源任务 failed，错误码 EXECUTION_FAILED。',
    'c 的远端任务 failed 且错误码一致。',
    'a 的任务总数只增加 1。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 200 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['fail'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const snapA0 = await lab.getSnapshot('a')
    const created = await lab.createTask('a', {
      title: '失败传播 ROUTE-005', description: '验证远端失败结构化回传且不自动重试',
      workflow: 'fail', mode: 'network', taskDeadlineMs: 20000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 30000 })
    ctx.check('源任务失败', task.status === 'failed', JSON.stringify(task.error || null))
    ctx.check('源错误码 EXECUTION_FAILED', task.error?.code === 'EXECUTION_FAILED', String(task.error?.code))
    const snapC = await lab.getSnapshot('c')
    const remoteC = (snapC.tasks || []).find(item => item.taskId === created.taskId)
    ctx.check('c 的远端任务失败', Boolean(remoteC && remoteC.status === 'failed'), JSON.stringify(remoteC ? { status: remoteC.status, error: remoteC.error } : null))
    ctx.check('c 的远端错误码一致', remoteC?.error?.code === 'EXECUTION_FAILED', JSON.stringify(remoteC?.error || null))
    const snapA = await lab.getSnapshot('a')
    ctx.check('a 任务总数只增加 1（无自动重试）', snapA.tasks.length === snapA0.tasks.length + 1, `${snapA0.tasks.length} -> ${snapA.tasks.length}`)
  },
}
