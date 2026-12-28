export default {
  id: 'ROUTE-003',
  title: '广播到达全部关联节点而无候选接受时结构化失败',
  priority: 'P0',
  category: 'route',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-ROUTE-03'],
  purpose: '验证固定广播下邀请按传播过滤器到达全部关联节点（含远端节点），没有任何节点能接受时源任务在任务截止处结构化失败且不产生远端任务。',
  preconditions: ['chain3：a-b、b-c 双向关联；a、b、c 均不接受 probe；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    '记录 c 的初始任务数量。',
    'a 创建 probe 任务，任务总寿命 taskDeadlineMs=4s（邀请、接受与执行共用同一截止）；等待任务终态。',
    '检查各节点 /lab/events 邀请记录与 c 的任务数量。',
  ],
  expected: [
    '源任务 failed，错误码 NO_CANDIDATE_CONNECTED，phase=dispatch。',
    'b 有该 offerId 的邀请记录并继续转发，过滤器含 a、b；c 有该 offerId 的邀请记录，过滤器含 a、b、c，且无更多可转发目标。',
    'c 没有该任务，任务总数不变。',
  ],
  notes: ['本用例取代旧的超跳数失败场景：当前协议没有跳数上限，邀请按传播过滤器广播到未覆盖的关联节点，失败只由截止时间内有无候选接受决定。'],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: [] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const snapC0 = await lab.getSnapshot('c')
    const created = await lab.createTask('a', {
      title: '无候选探测 ROUTE-003',
      description: '没有节点能接受 probe 时任务应在截止处结构化失败',
      workflow: 'probe', mode: 'network', probeReply: '不应执行',
      taskDeadlineMs: 4000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 20000 })
    ctx.check('源任务失败', task.status === 'failed', JSON.stringify(task.error || null))
    ctx.check('错误码 NO_CANDIDATE_CONNECTED', task.error?.code === 'NO_CANDIDATE_CONNECTED', String(task.error?.code))
    ctx.check('失败阶段为 dispatch', task.error?.phase === 'dispatch', String(task.error?.phase))
    const offerId = task.attempt?.offerId
    const eventsB = (await lab.getEvents('b')).events || []
    ctx.check('b 收到该邀请并继续转发', eventsB.some(event => event.offerId === offerId && event.forwarded && [lab.nodes.a.nodeId, lab.nodes.b.nodeId].every(nodeId => event.seenNodeIds.includes(nodeId))), JSON.stringify(eventsB.map(event => ({ reason: event.reason, seenKind: event.seenKind, seen: event.seenNodeIds }))))
    const eventsC = (await lab.getEvents('c')).events || []
    ctx.check('c 经转发收到该邀请且过滤器含 a、b、c', eventsC.some(event => event.offerId === offerId && [lab.nodes.a.nodeId, lab.nodes.b.nodeId, lab.nodes.c.nodeId].every(nodeId => event.seenNodeIds.includes(nodeId))), JSON.stringify(eventsC.map(event => ({ reason: event.reason, seenKind: event.seenKind, seen: event.seenNodeIds }))))
    const snapC = await lab.getSnapshot('c')
    ctx.check('c 没有该任务', !snapC.tasks.some(item => item.taskId === created.taskId))
    ctx.check('c 任务总数不变', snapC.tasks.length === snapC0.tasks.length, `${snapC0.tasks.length} -> ${snapC.tasks.length}`)
  },
}
