import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWorkPrompt, cannotHandleReason, sanitizeWorkSummary } from '../lib/dsh-work-runner.mjs'

test('通用任务提示包含任务描述、Git 仓库地址与不能完成时的返回约定', () => {
  const prompt = buildWorkPrompt({
    title: '打包 Linux 版客户端', description: '构建并回传压缩包',
    workspaceDir: 'C:\\tmp\\work-routing\\workspace',
    deliverablesDir: 'C:\\tmp\\work-routing\\workspace\\deliverables',
    resources: [{ name: '风控仓库', kind: 'git', locator: 'http://git.example/risk.git' }],
  })
  assert.match(prompt, /打包 Linux 版客户端/)
  assert.match(prompt, /构建并回传压缩包/)
  assert.match(prompt, /http:\/\/git\.example\/risk\.git/)
  assert.match(prompt, /CANNOT_COMPLETE/)
  assert.match(prompt, /不要进入 plan mode/)
  assert.match(prompt, /不要 push 到远端/)
})

test('执行摘要不会回显内部工作区绝对路径', () => {
  const workspaceDir = 'C:\\tmp\\dsh\\node\\tasks\\abc\\workspace'
  const deliverablesDir = workspaceDir + '\\deliverables'
  const raw = '已生成 [包](</C:/tmp/dsh/node/tasks/abc/workspace/deliverables/app.tar.gz>)，源码在 ' + workspaceDir + '\\src；文件 URL：' + 'file:///C:/tmp/dsh/node/tasks/abc/workspace/deliverables/app.tar.gz'
  const summary = sanitizeWorkSummary(raw, { workspaceDir, deliverablesDir, cwd: workspaceDir })
  assert.equal(summary.includes('C:\\tmp'), false)
  assert.equal(summary.includes('C:/tmp'), false)
  assert.equal(summary.includes('file:///C:/tmp'), false)
  assert.match(summary, /工作区\/deliverables\/app\.tar\.gz/)
})

test('CANNOT_COMPLETE 识别覆盖带下划线的标记、格式与误报边界', () => {
  assert.equal(cannotHandleReason('CANNOT_COMPLETE: 自检要求当前节点声明不能处理'), '自检要求当前节点声明不能处理')
  assert.equal(cannotHandleReason('**CANNOT_COMPLETE:** 当前不是 Linux 节点'), '当前不是 Linux 节点')
  assert.equal(cannotHandleReason('\nCANNOT_COMPLETE: 缺少工具链'), '缺少工具链')
  assert.equal(cannotHandleReason('CANNOT_COMPLETE'), '当前节点无法完成该任务。')
  assert.equal(cannotHandleReason('自检说明：\nCANNOT_COMPLETE: 缺少工具链'), null)
  assert.equal(cannotHandleReason('已完成。\nCANNOT_COMPLETE: 只是引用'), null)
  assert.equal(cannotHandleReason('CANNOT_COMPLETED 不是标记'), null)
})
