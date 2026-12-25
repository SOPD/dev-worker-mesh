import { randomBytes } from 'node:crypto'
import { b64, sha256Hex } from './helpers.mjs'

export default {
  id: 'FILE-002',
  title: '文件边界负载与 Range 下载',
  priority: 'P1',
  category: 'file',
  suites: ['full'],
  requirements: ['REQ-FILE-01'],
  purpose: '验证空文件、1 字节、1MiB 随机二进制和 Unicode 文件名的回显边界，以及 Range、HEAD 下载。',
  preconditions: ['chain3：a-b、b-c 双向关联；仅 c 接受 file-echo；a 的遴选窗口 selectionMs=300ms。'],
  steps: [
    'a 创建一个携带 4 个附件的 file-echo network 任务。',
    '逐附件核对输出大小、sha256 与下载内容。',
    '对 1MiB 输出执行 Range 前缀/后缀、非法 Range、越界 Range 与 HEAD 检查。',
  ],
  expected: [
    '四类附件输出均与输入逐字节一致。',
    'bytes=0-99 返回 206 与正确 content-range；bytes=-50 返回 206 后缀内容。',
    '非法 Range 与越界 Range 返回 416；HEAD 返回 200 与正确 content-length。',
  ],
  notes: ['若空文件或某边界触发真实产品缺陷，保留用例并如实报告失败证据。'],
  async run(ctx) {
    const lab = await ctx.createLab({
      nodes: {
        a: { acceptWorkflows: [], selectionMs: 300 },
        b: { acceptWorkflows: [] },
        c: { acceptWorkflows: ['file-echo'] },
      },
      links: [['a', 'b'], ['b', 'c']],
    })
    const bigBuffer = randomBytes(1024 * 1024)
    const unicodeBuffer = Buffer.from('Unicode 文件名与内容测试 FILE-002。', 'utf8')
    const attachments = [
      { name: 'empty.txt', mimeType: 'text/plain; charset=utf-8', dataBase64: b64(Buffer.alloc(0)) },
      { name: 'one.bin', mimeType: 'application/octet-stream', dataBase64: b64(Buffer.from([0x42])) },
      { name: 'big-random.bin', mimeType: 'application/octet-stream', dataBase64: b64(bigBuffer) },
      { name: '中文文件名-测试.txt', mimeType: 'text/plain; charset=utf-8', dataBase64: b64(unicodeBuffer) },
    ]
    const created = await lab.createTask('a', {
      title: '文件边界 FILE-002', description: '空文件、1 字节、1MiB 随机二进制与 Unicode 文件名',
      workflow: 'file-echo', mode: 'network', attachments,
      taskDeadlineMs: 60000,
    })
    const task = await lab.waitTask('a', created.taskId, { timeoutMs: 90000 })
    ctx.check('源任务成功', task.status === 'succeeded', JSON.stringify(task.error || null))
    const outputs = (task.files || []).filter(file => file.role === 'output')
    for (const attachment of attachments) {
      const expected = Buffer.from(attachment.dataBase64, 'base64')
      const output = outputs.find(file => file.name === attachment.name)
      ctx.check('输出存在且大小正确：' + attachment.name, Boolean(output && output.size === expected.length), JSON.stringify(output ? { name: output.name, size: output.size } : null))
      ctx.check('输出 sha256 正确：' + attachment.name, Boolean(output && output.sha256 === sha256Hex(expected)), String(output?.sha256))
      const download = await lab.downloadFile('a', created.taskId, output.fileId)
      ctx.check('下载内容逐字节一致：' + attachment.name, download.status === 200 && download.buffer.equals(expected), 'status=' + download.status + ' bytes=' + download.buffer.length)
    }
    const bigOutput = outputs.find(file => file.name === 'big-random.bin')
    const prefix = await lab.downloadFile('a', created.taskId, bigOutput.fileId, { headers: { range: 'bytes=0-99' } })
    ctx.check('Range 前缀返回 206 与 content-range', prefix.status === 206 && prefix.headers.get('content-range') === 'bytes 0-99/' + bigBuffer.length, 'status=' + prefix.status + ' content-range=' + prefix.headers.get('content-range'))
    ctx.check('Range 前缀内容正确', prefix.buffer.equals(bigBuffer.subarray(0, 100)), 'bytes=' + prefix.buffer.length)
    const suffix = await lab.downloadFile('a', created.taskId, bigOutput.fileId, { headers: { range: 'bytes=-50' } })
    ctx.check('Range 后缀返回 206 且内容正确', suffix.status === 206 && suffix.buffer.equals(bigBuffer.subarray(bigBuffer.length - 50)), 'status=' + suffix.status + ' bytes=' + suffix.buffer.length)
    const outOfRange = await lab.downloadFile('a', created.taskId, bigOutput.fileId, { headers: { range: 'bytes=' + bigBuffer.length + '-' } })
    ctx.check('越界 Range 返回 416', outOfRange.status === 416, 'status=' + outOfRange.status)
    const malformed = await lab.downloadFile('a', created.taskId, bigOutput.fileId, { headers: { range: 'bytes=abc' } })
    ctx.check('非法 Range 返回 416', malformed.status === 416, 'status=' + malformed.status)
    const head = await lab.downloadFile('a', created.taskId, bigOutput.fileId, { method: 'HEAD' })
    ctx.check('HEAD 返回 200 与正确长度', head.status === 200 && head.headers.get('content-length') === String(bigBuffer.length), 'status=' + head.status + ' content-length=' + head.headers.get('content-length'))
  },
}
