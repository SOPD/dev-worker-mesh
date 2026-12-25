export default {
  id: 'ROUTE-003',
  title: 'maxHops=1 时邀请不达远端并结构化失败',
  priority: 'P0',
  category: 'route',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-ROUTE-03'],
  purpose: '验证邀请 hop 超限时不产生远端任务，源任务因无候选接受而结构化失败。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 可处理 probe。'],
  steps: [
    'a 创建 probe 任务，maxHops=1，较短 offerTtlMs。',
    '等待任务终态。',
    '检查 c 任务数量未增加。',
  ],
  expected: [
    '源任务 failed，错误码 NO_CANDIDATE_CONNECTED，phase=dispatch。',
    'c 没有该任务，任务总数不变。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [] },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const snapC0 = await lab.getSnapshot('c')
    const created = await lab.createTask('a', {
      title: '超跳数探测 ROUTE-003',
      description: 'maxHops=1 时邀请不应到达 c',
      workflow: 'probe', mode: 'network', probeReply: '不应执行',
      offerTtlMs: 700, taskDeadlineMs: 5000, maxHops: 1,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 15000 })
    ctx.check('源任务失败', task.status === 'failed', JSON.stringify(task.error || null))
    ctx.check('错误码 NO_CANDIDATE_CONNECTED', task.error?.code === 'NO_CANDIDATE_CONNECTED', String(task.error?.code))
    ctx.check('失败阶段为 dispatch', task.error?.phase === 'dispatch', String(task.error?.phase))
    const snapC = await lab.getSnapshot('c')
    ctx.check('c 没有该任务', !snapC.tasks.some(item => item.taskId === created.taskId))
    ctx.check('c 任务总数不变', snapC.tasks.length === snapC0.tasks.length, `${snapC0.tasks.length} -> ${snapC.tasks.length}`)
  },
}
