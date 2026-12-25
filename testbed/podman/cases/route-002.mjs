export default {
  id: 'ROUTE-002',
  title: '四节点环状拓扑沿路由历史广播、offerId 去重与唯一授予',
  priority: 'P1',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-ROUTE-01'],
  purpose: '验证固定广播下邀请沿路由历史转发到达第四节点、不回到历史中的节点，同一 offerId 的冗余副本被去重，任务唯一授予唯一可执行候选。',
  preconditions: ['环状拓扑：a-b、b-c、c-d、a-d 双向关联；仅 d 接受 probe；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    'a 创建 probe 任务，任务总寿命 taskDeadlineMs=25s。',
    '等待终态并核对授予与远端任务分布。',
    '读取各节点 /lab/events 邀请处理记录，核对广播路径、去重与不回到路由历史。',
  ],
  expected: [
    '源任务 succeeded 且被授予 d；d 存在该远端任务且 succeeded；b、c 没有该任务。',
    'b、c 各有该 offerId 的邀请记录并继续转发（c 收到的 routeHistory 为 [a,b]）。',
    'd 收到该 offerId 的两份副本（a 直达与经 a-b-c 链转发），仅接受一次；冗余副本显式去重（DUPLICATE）作为观察项记录。',
    '任何节点都没有 IN_ROUTE_HISTORY 记录；a（源）没有任何邀请记录。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: [] },
        d: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'd']],
    })
    const reply = 'ROUTE-002-好'
    const created = await lab.createTask('a', {
      title: '四节点环状探测 ROUTE-002',
      description: '验证固定广播沿路由历史到达第四节点并去重',
      workflow: 'probe', mode: 'network', probeReply: reply,
      taskDeadlineMs: 25000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 35000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    ctx.check('任务被授予 d', task.attempt?.grantedNodeId === lab.nodes.d.nodeId, String(task.attempt?.grantedNodeId))
    const snapD = await lab.getSnapshot('d')
    const remoteD = snapD.tasks.find(item => item.taskId === created.taskId)
    ctx.check('d 存在该远端任务且成功', Boolean(remoteD && remoteD.origin === 'remote' && remoteD.status === 'succeeded'), JSON.stringify(remoteD ? { status: remoteD.status, origin: remoteD.origin } : null))
    for (const alias of ['b', 'c']) {
      const snap = await lab.getSnapshot(alias)
      ctx.check(`${alias} 没有该任务`, !snap.tasks.some(item => item.taskId === created.taskId))
    }
    const offerId = task.attempt?.offerId
    ctx.check('attempt 含 offerId', Boolean(offerId), JSON.stringify(task.attempt || null))
    async function eventsFor(alias) {
      return (await lab.getEvents(alias)).events || []
    }
    async function waitForEvent(alias, predicate, timeoutMs = 6000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const events = await eventsFor(alias)
        if (events.some(predicate)) return true
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      return false
    }
    const historyOf = (...aliases) => JSON.stringify(aliases.map(alias => lab.nodes[alias].nodeId))
    ctx.check('b 收到邀请并沿路由历史转发（routeHistory [a]）', await waitForEvent('b', event => event.offerId === offerId && event.forwarded && JSON.stringify(event.routeHistory) === historyOf('a')), JSON.stringify((await eventsFor('b')).map(event => ({ reason: event.reason, history: event.routeHistory?.length }))))
    ctx.check('c 收到邀请并沿路由历史转发（routeHistory [a,b]）', await waitForEvent('c', event => event.offerId === offerId && event.forwarded && JSON.stringify(event.routeHistory) === historyOf('a', 'b')), JSON.stringify((await eventsFor('c')).map(event => ({ reason: event.reason, history: event.routeHistory?.length }))))
    const dDirect = await waitForEvent('d', event => event.offerId === offerId && JSON.stringify(event.routeHistory) === historyOf('a'))
    const dChain = await waitForEvent('d', event => event.offerId === offerId && JSON.stringify(event.routeHistory) === historyOf('a', 'b', 'c'))
    ctx.check('d 收到 a 直达的邀请', dDirect)
    ctx.check('同一邀请经 a-b-c 链也到达 d（多跳证据）', dChain)
    const dSeen = (await eventsFor('d')).filter(event => event.offerId === offerId)
    ctx.check('d 收到两份副本且仅接受一次', dSeen.length >= 2 && dSeen.filter(event => event.accepted).length === 1, JSON.stringify(dSeen.map(event => ({ reason: event.reason, accepted: event.accepted }))))
    ctx.record('冗余副本显式去重（DUPLICATE）', dSeen.some(event => event.reason === 'DUPLICATE'), JSON.stringify(dSeen.map(event => event.reason)))
    const loopHits = []
    for (const alias of ['a', 'b', 'c', 'd']) {
      const events = await eventsFor(alias)
      if (events.some(event => event.reason === 'IN_ROUTE_HISTORY')) loopHits.push(alias)
    }
    ctx.check('没有节点收到回到路由历史的邀请', loopHits.length === 0, JSON.stringify(loopHits))
    ctx.check('a（源）没有任何邀请记录', (await eventsFor('a')).length === 0, JSON.stringify((await eventsFor('a')).map(event => event.reason)))
  },
}
