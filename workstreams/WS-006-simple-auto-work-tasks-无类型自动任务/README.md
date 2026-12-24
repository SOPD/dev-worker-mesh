---
id: WS-006
name: simple-auto-work-tasks
zhName: 无类型自动任务
status: review
priority: P1
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261224-008-simple-auto-work-tasks.md
related:
  - docs/DESIGN.md
  - WS-002
  - WS-005
blockedBy: []
nextAction: Linux 节点恢复在线并更新到当前包后，完成真实自动转发验收；确认后把 REQ-20261224-008 与 WS-006 更新为 verified / accepted
resumeCondition: 192.0.2.121:8658 的 Linux 节点恢复在线并更新到带通用执行器与远端任务读模型的版本时恢复验收
updatedAt: 2026-12-24
---

# [待验收] 无类型自动任务（simple-auto-work-tasks）

## 目标与范围

让任务提交回归“只写要做什么”：不需要先选 local/network，不需要先配置或选择工作流类型。节点先在本机用 DSH Agent 尝试执行，本机明确做不了时自动转发给已关联节点，由能做的节点接单、执行并把结果和产物回传；接收节点的任务中心也能看到收到的任务及来源。

不包含：自动拆任务、已授予失败后的自动重试、传输加密和任意仓库凭据托管。

## 关联需求

- `specs/dev-worker-mesh/requirements/REQ-20261224-008-simple-auto-work-tasks.md`

## 当前状态

- 已完成：默认通用 work 任务、无 mode/workflow 提交、本机执行器优先、CANNOT_COMPLETE 自动转发、多节点接单、接收任务落盘与任务中心可见、源与接收端都可列出并下载回传产物、来源标签与客户端三页签。
- 已完成：DSH Agent 通用执行器通过宿主 ctx.agents.create + standard preset 运行；Git 仓库地址随任务快照下发，执行摘要脱敏。
- 已完成：DSH 客户端恢复可选的独立“工作流配置”页签与按已发布工作流执行区，并已删除其中的“执行模板”下拉（工作流没有任务类型或执行模板）；普通任务中心仍只保留标题/描述表单，不提供 workflow 类型/模式选择，并标出“接收的远端任务”。
- 自动化：npm run verify 通过：8 个 REQ、6 个专项、工作流测试 2 项、插件测试 48 项。新增 test/work-routing.test.mjs 的 5 项双节点 HTTP 测试与 test/dsh-work-runner.test.mjs 的 3 项提示/脱敏/CANNOT_COMPLETE 测试。
- 真实 DSH 本地执行：重载 desktop profile 插件后，dev_worker_task_submit 提交不带 mode/workflow 的通用任务（072840bc-302b-42f4-8677-b8423b5fc53f）→ 真实 DSH Agent 在隔离工作区写入 deliverables/final-check.txt → 任务成功并回传文件；任务中心 API 摘要不含任何内部工作区绝对路径。第一次真实通用任务（6e2a3d2d-c550-4892-962a-7203ccd6a07f）曾暴露摘要回显完整工作区路径，已加脱敏并重载复验。
- 真实 DSH 不能处理分支：DSH Agent 返回首行 `CANNOT_COMPLETE: ...` 后，源任务从 running 自动转入 dispatching/mode=network；当时 Linux 节点离线，任务以 NO_CANDIDATE_CONNECTED 失败，未伪造成功。第一次自检（120ae8a1-56c0-42ab-a3c7-a6137c147fde）发现 CANNOT_COMPLETE 的 \b 边界错误导致下划线标记未识别，已修复为读取首个非空行并添加回归；第二次自检（2309ef0b-eab3-452e-840d-67805da9215e）按预期失败。
- 未完成：Linux 节点 192.0.2.121:8658 当前离线（多次重连与直连身份请求均超时），因此真实跨机自动转发、Linux 接单回传和 Linux 任务中心展示尚待恢复节点后验收。双节点自动转发与接收可见由 test/work-routing.test.mjs 的真实 HTTP 双节点测试覆盖。
- 下一步：见 frontmatter nextAction；恢复条件：见 frontmatter resumeCondition。

## 交接记录

- 2026-12-24：用户否定“提交前选择 local/network 与工作流类型”的旧设计，要求本机优先、做不了自动转发、接收任务中心可见、可实际打包。按此新建 REQ-20261224-008 与 WS-006。
- 2026-12-24：DSH 更新到 0.4.0-alpha.1 后兼容性核查通过，插件仍 active；真实通用任务返回 DSH-UPDATE-OK，48 项插件测试通过。
- 2026-12-24：用户反馈“任务流配置界面没了”；恢复可选“工作流配置”页签（WorkflowConfigurationPanel）与按已发布工作流执行区（WorkflowRunPanel）；普通任务中心提交仍只填标题/描述。
- 2026-12-24：新增 test/work-routing.test.mjs 红灯契约，完成 NodeService 自动路由、接收远端任务读模型、DSH Agent work runner、产物回传、客户端无工作流表单。
- 2026-12-24：真实桌面 DSH 插件重载后，通用任务（无 mode/workflow）经本地 DSH Agent 执行成功并回传 smoke.txt；真实 Linux 节点离线，待恢复后补跨节点验收。
- 2026-12-24：真实执行两次复验：摘要路径脱敏通过；真实 Agent 的 CANNOT_COMPLETE 能触发自动转发，节点离线时正确以 NO_CANDIDATE_CONNECTED 失败。4 条自检任务已从运行数据中清理，任务中心恢复为验证前的 6 条既有任务。
- 2026-12-24：按用户反馈彻底删除“执行模板/任务类型/templateId”概念：工作流配置页签只保留名称/说明/资源范围/权限申请的可复用定义与 AI 草稿/自检/发布/归档/按已发布工作流执行区；工作流任务经 admission 归一为通用 work，统一由节点 DSH Agent work 执行器执行、只带工作流选中的资源、只在当前节点本地执行且不自动转发。普通任务提交（只填标题/描述）与自动路由不变。
