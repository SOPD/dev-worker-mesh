export default {
  id: 'ROUTE-002',
  title: '四节点环状拓扑按传播过滤器广播与唯一授予',
  priority: 'P1',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-ROUTE-01'],
  purpose: '验证固定广播下邀请经传播过滤器转发到链上更远节点、不发给已声明覆盖的节点，任务唯一授予唯一可执行候选。',
  preconditions: ['环状拓扑：a-b、b-c、c-d、a-d 双向关联；仅 d 接受 probe；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    'a 创建 probe 任务，任务总寿命 taskDeadlineMs=25s。',
    '等待终态并核对授予与远端任务分布。',
    '读取各节点 /lab/events 邀请处理记录，核对传播过滤器与转发目标。',
  ],
  expected: [
    '源任务 succeeded 且被授予 d；d 存在该远端任务且 succeeded；b、c 没有该任务。',
    'b 收到邀请并转发给 c；c 收到邀请但过滤器已覆盖其余关联节点，不再转发。',
    'd 收到 a 直达的邀请并接受一次；b、c 不再向 d 发送已被 a 声明的目标。',
    'a（源）没有任何邀请记录。',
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
      description: '验证固定广播按传播过滤器到达链上更远节点',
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
    const idsOf = (...aliases) => aliases.map(alias => lab.nodes[alias].nodeId)
    const covers = (event, ...aliases) => idsOf(...aliases).every(nodeId => event.seenNodeIds.includes(nodeId))
    const bOffer = await waitForEvent('b', event => event.offerId === offerId && event.forwarded)
    const cOffer = await waitForEvent('c', event => event.offerId === offerId)
    ctx.check('b 收到邀请并转发给 c', bOffer)
    ctx.check('b 收到的过滤器含 a、b、d', await waitForEvent('b', event => event.offerId === offerId && covers(event, 'a', 'b', 'd')), JSON.stringify((await eventsFor('b')).map(event => ({ reason: event.reason, seenKind: event.seenKind, seen: event.seenNodeIds }))))
    ctx.check('c 经 b 转发收到邀请', cOffer)
    ctx.check('c 收到的过滤器含 a、b、c、d 且不再转发', await waitForEvent('c', event => event.offerId === offerId && !event.forwarded && covers(event, 'a', 'b', 'c', 'd')), JSON.stringify((await eventsFor('c')).map(event => ({ reason: event.reason, forwarded: event.forwarded, seenKind: event.seenKind, seen: event.seenNodeIds }))))
    const dDirect = await waitForEvent('d', event => event.offerId === offerId && event.accepted)
    ctx.check('d 收到 a 直达的邀请并接受', dDirect)
    const dSeen = (await eventsFor('d')).filter(event => event.offerId === offerId)
    ctx.check('d 只收到一份邀请并仅接受一次', dSeen.length === 1 && dSeen.filter(event => event.accepted).length === 1, JSON.stringify(dSeen.map(event => ({ reason: event.reason, accepted: event.accepted }))))
    ctx.check('a（源）没有任何邀请记录', (await eventsFor('a')).length === 0, JSON.stringify((await eventsFor('a')).map(event => event.reason)))
  },
}
