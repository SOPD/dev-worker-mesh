import { sha256Hex } from './helpers.mjs'

export default {
  id: 'ROUTE-007',
  title: '无本机执行器时自动转发到 stub 节点',
  priority: 'P0',
  category: 'route',
  suites: ['regression', 'full'],
  requirements: ['REQ-WORK-01', 'REQ-ROUTE-04'],
  purpose: '验证通用 work 在本机无执行器时自动转发到有 stub 执行器的节点，并正确回传摘要和产物。',
  preconditions: ['chain3：a-b、b-c 双向关联；a、b 无 workRunner；c 启用 LAB_STUB_WORK_RUNNER stub；a 的遴选窗口 selectionMs=200ms。'],
  steps: [
    'a 仅提交标题与描述（默认 workflow=work，不显式 mode）。',
    '等待终态并核对自动转发、授予、摘要与产物。',
    '经 a 的节点端口下载产物并逐字节比对。',
  ],
  expected: [
    '源任务 succeeded，模式转为 network，被授予 c。',
    '摘要含 stub-work-runner 标记，产物内容等于 stub-work-runner:<taskId>。',
    'b 无该任务记录。',
  ],
  notes: ['本用例 workRunner 为测试 stub，仅验证通用 work 的自动路由与产物回传链路，不是 DSH Agent 真实执行。', '测试床未注入 fitAssessor，通用 work 走无适配推断的旧本地/广播路径；fitAssessor 推断边界由产品单测 test/work-routing.test.mjs 覆盖。'],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 200 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: [], stubWorkRunner: true },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const created = await lab.createTask('a', { title: '通用 work 自动转发 ROUTE-007', description: '源与中继无 workRunner，仅 c 有 stub workRunner', taskDeadlineMs: 30000 })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 30000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    ctx.check('任务模式转为 network', task.mode === 'network', String(task.mode))
    ctx.check('任务被授予 c', task.attempt?.grantedNodeId === lab.nodes.c.nodeId, String(task.attempt?.grantedNodeId))
    ctx.check('摘要来自 stub workRunner', typeof task.result?.summary === 'string' && task.result.summary.includes('stub-work-runner'), String(task.result?.summary))
    const outputFile = (task.files || []).find(file => file.role === 'output')
    ctx.check('存在输出产物', Boolean(outputFile && outputFile.name === 'stub-artifact.txt'), JSON.stringify(outputFile ? { name: outputFile.name, size: outputFile.size } : null))
    const expected = Buffer.from('stub-work-runner:' + created.taskId, 'utf8')
    ctx.check('产物 sha256 与预期一致', outputFile?.sha256 === sha256Hex(expected), String(outputFile?.sha256))
    const download = await lab.downloadFile('a', created.taskId, outputFile.fileId)
    ctx.check('经源节点下载路由取回产物且内容正确', download.status === 200 && download.buffer.equals(expected), 'status=' + download.status + ' bytes=' + download.buffer.length)
    const snapB = await lab.getSnapshot('b')
    ctx.check('b 没有任务记录', !(snapB.tasks || []).some(item => item.taskId === created.taskId))
    ctx.record('stub 说明', true, 'workRunner 为 LAB_STUB_WORK_RUNNER stub，不是 DSH Agent')
  },
}
