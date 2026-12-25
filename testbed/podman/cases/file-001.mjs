import { b64, sha256Hex } from './helpers.mjs'

export default {
  id: 'FILE-001',
  title: '中文文本附件经 file-echo 正确往返',
  priority: 'P0',
  category: 'file',
  suites: ['smoke', 'regression', 'full'],
  requirements: ['REQ-FILE-01'],
  purpose: '验证中文文件名和内容的附件经 file-echo 往返后字节和 SHA-256 一致，且下载路由可取回。',
  preconditions: ['chain3：a-b、b-c 双向关联；仅 c 接受 file-echo；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    'a 创建带中文附件的 file-echo network 任务。',
    '等待终态并核对输出产物元数据。',
    '经 a 的节点端口下载产物并逐字节比对。',
  ],
  expected: [
    '源任务 succeeded，输出产物名称/大小/sha256 与输入一致。',
    'b 无任务；c 的远端任务含正确输出产物。',
    '下载路由取回内容与输入逐字节一致。',
  ],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['file-echo'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const inputBuffer = Buffer.from('你好，Podman 组网！FILE-001 中文输入。', 'utf8')
    const created = await lab.createTask('a', {
      title: '文件回显 FILE-001', description: '验证中文文件名附件经 file-echo 往返',
      workflow: 'file-echo', mode: 'network',
      attachments: [{ name: '中文输入.txt', mimeType: 'text/plain; charset=utf-8', dataBase64: b64(inputBuffer) }],
      taskDeadlineMs: 30000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 40000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    const outputFile = (task.files || []).find(file => file.role === 'output')
    ctx.check('输出产物元数据正确', Boolean(outputFile && outputFile.name === '中文输入.txt' && outputFile.size === inputBuffer.length && outputFile.sha256 === sha256Hex(inputBuffer)), JSON.stringify(outputFile ? { name: outputFile.name, size: outputFile.size, sha256: String(outputFile.sha256).slice(0, 12) } : null))
    const snapB = await lab.getSnapshot('b')
    ctx.check('b 没有任务', !(snapB.tasks || []).some(item => item.taskId === created.taskId))
    const snapC = await lab.getSnapshot('c')
    const remoteC = (snapC.tasks || []).find(item => item.taskId === created.taskId)
    const remoteOutput = (remoteC?.result?.artifacts || []).find(file => file.name === '中文输入.txt')
    ctx.check('c 远端任务含正确输出产物', Boolean(remoteOutput && remoteOutput.sha256 === sha256Hex(inputBuffer)), JSON.stringify(remoteOutput ? { name: remoteOutput.name, sha256: String(remoteOutput.sha256).slice(0, 12) } : null))
    const download = await lab.downloadFile('a', created.taskId, outputFile.fileId)
    ctx.check('下载路由取回内容逐字节一致', download.status === 200 && download.buffer.equals(inputBuffer), 'status=' + download.status + ' bytes=' + download.buffer.length)
  },
}
