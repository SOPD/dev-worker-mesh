export default {
  id: 'FAULT-001',
  title: '执行节点暂停时结构化失败并恢复',
  priority: 'P1',
  category: 'fault',
  suites: ['full'],
  requirements: ['REQ-FAULT-01'],
  purpose: '验证候选节点不可用时任务在统一任务截止（expiresAt）到达后结构化失败，恢复后可继续执行。',
  preconditions: ['chain3：a-b、b-c 双向关联；c 接受 probe；a 的遴选窗口 selectionMs=200ms。'],
  steps: [
    '基线 probe 成功。',
    'podman pause c 后提交短 taskDeadlineMs（5s 总寿命）的 probe，任务在 expiresAt 到达后以 NO_CANDIDATE_CONNECTED 失败。',
    '核对源任务失败与 c 无远端任务；unpause 并等待恢复后再次 probe。',
  ],
  expected: [
    '暂停期任务 failed 且错误码 NO_CANDIDATE_CONNECTED。',
    '恢复后 c 没有该远端任务。',
    '恢复后新 probe 成功。',
  ],
  notes: ['本用例以暂停容器（cgroup freezer）模拟节点不可用，不等同于网络包级丢包。'],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 200 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['probe'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const baseline = await lab.createTask('a', { title: 'FAULT-001 基线', description: '暂停前确认链路可用', workflow: 'probe', mode: 'network', probeReply: 'FAULT-001-基线', taskDeadlineMs: 20000 })
    const baselineTask = await lab.waitTask('a', baseline.taskId, { timeoutMs: 30000 })
    ctx.check('基线探测成功', baselineTask.status === 'succeeded', JSON.stringify(baselineTask.error || null))
    await lab.nodes.c.pause()
    ctx.info('已暂停容器 c（cgroup freezer 暂停，模拟节点不可用，不等同包级丢包）')
    const duringPause = await lab.createTask('a', { title: 'FAULT-001 暂停期探测', description: 'c 暂停期间不应有候选接受', workflow: 'probe', mode: 'network', probeReply: '不应执行', taskDeadlineMs: 5000 })
    const pauseTask = await lab.waitTask('a', duringPause.taskId, { timeoutMs: 20000 })
    ctx.check('暂停期任务失败', pauseTask.status === 'failed', JSON.stringify(pauseTask.error || null))
    ctx.check('错误码 NO_CANDIDATE_CONNECTED', pauseTask.error?.code === 'NO_CANDIDATE_CONNECTED', String(pauseTask.error?.code))
    await lab.nodes.c.unpause()
    await lab.nodes.c.waitForHealth(60000)
    const snapC = await lab.getSnapshot('c')
    ctx.check('恢复后 c 没有该远端任务', !(snapC.tasks || []).some(item => item.taskId === duringPause.taskId), JSON.stringify((snapC.tasks || []).map(item => item.taskId.slice(0, 8))))
    const afterResume = await lab.createTask('a', { title: 'FAULT-001 恢复后探测', description: 'c 恢复后链路应可用', workflow: 'probe', mode: 'network', probeReply: 'FAULT-001-恢复', taskDeadlineMs: 20000 })
    const resumeTask = await lab.waitTask('a', afterResume.taskId, { timeoutMs: 30000 })
    ctx.check('恢复后探测成功', resumeTask.status === 'succeeded', JSON.stringify(resumeTask.error || null))
  },
}
