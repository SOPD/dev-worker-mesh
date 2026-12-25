export default {
  id: 'ROUTE-006',
  title: '六个 probe 并发时不串任务且记录时延',
  priority: 'P1',
  category: 'route',
  suites: ['full'],
  requirements: ['REQ-ROUTE-04'],
  purpose: '验证多个 probe 任务并发时上下文互不串扰，结果与任务一一对应，并记录总耗时和 p95。',
  preconditions: ['chain3：a-b、b-c 双向关联；仅 c 接受 probe。'],
  steps: [
    '并发提交 6 个 probe 任务，probeReply 各不相同。',
    '等待全部终态，逐任务核对摘要。',
    '核对 c 的远端任务数量与内容，记录时延指标。',
  ],
  expected: [
    '6 个源任务全部 succeeded 且摘要与各自 probeReply 一致。',
    'c 恰好有 6 个对应远端任务且内容正确。',
  ],
  notes: ['指标仅记录实际测量值，不构成产品验收阈值。'],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], acceptDecisionMs: 150 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const count = 6
    const replies = Array.from({ length: count }, (unused, index) => 'ROUTE-006-' + index)
    const replyByTask = new Map()
    const startedAt = Date.now()
    const created = []
    for (let index = 0; index < count; index += 1) {
      const task = await lab.createTask('a', {
        title: '并发探测 ROUTE-006-' + index, description: '验证并发 probe 路由互不串扰',
        workflow: 'probe', mode: 'network', probeReply: replies[index],
        offerTtlMs: 8000, taskDeadlineMs: 30000, maxHops: 2,
      })
      replyByTask.set(task.taskId, replies[index])
      created.push(task)
    }
    const submitMs = Date.now() - startedAt
    const settled = await Promise.all(created.map(async task => {
      const begin = Date.now()
      const result = await lab.waitTask('a', task.taskId, { timeoutMs: 45000 })
      return { taskId: task.taskId, result, durationMs: Date.now() - begin }
    }))
    for (const entry of settled) {
      const expected = replyByTask.get(entry.taskId)
      ctx.check('任务成功且摘要正确 ' + expected, entry.result.status === 'succeeded' && entry.result.result?.summary === expected, JSON.stringify({ status: entry.result.status, summary: entry.result.result?.summary }))
    }
    const snapC = await lab.getSnapshot('c')
    const remoteC = (snapC.tasks || []).filter(item => item.origin === 'remote' && replyByTask.has(item.taskId))
    ctx.check('c 有 6 个对应远端任务', remoteC.length === count, String(remoteC.length))
    for (const item of remoteC) {
      const expected = replyByTask.get(item.taskId)
      ctx.check('c 远端任务摘要正确 ' + expected, item.status === 'succeeded' && item.result?.summary === expected, JSON.stringify({ status: item.status, summary: item.result?.summary }))
    }
    const durations = settled.map(entry => entry.durationMs).sort((x, y) => x - y)
    const totalMs = Date.now() - startedAt
    ctx.metrics.route006 = {
      count, totalMs, submitMs,
      durations,
      avgMs: Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length),
      maxMs: durations[durations.length - 1],
      p95Ms: durations[Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1)],
    }
  },
}
