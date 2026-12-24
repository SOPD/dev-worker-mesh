---
id: REQ-20261224-008
title: 无类型通用任务：本机优先执行与自动节点转发
domain: dev-worker-mesh
mode: standard
type: feature
status: implementing
realAcceptanceRequired: true
workstream: WS-006
---

# 无类型通用任务：本机优先执行与自动节点转发

## 业务需求

- 目标：让用户只用任务名称和任务描述发起通用任务，不再要求预先选择 local/network 或工作流类型；节点先在本机尝试执行，本机做不了时自动转发给已关联节点，能做的节点接单执行并把结果回传源节点。
- 成功标准：提交任务只需 `title` 与 `description`；普通任务不再默认变成 probe；本机可完成时直接在本机完成且不广播；本机不能完成时自动转发，获授节点执行后源任务成功并收到产物；接收节点任务中心能看到收到的远端任务、来源节点、状态与结果；节点配置的 Git 仓库地址随任务提供给执行节点。
- 范围：节点任务工具 schema、节点任务创建/路由/授予、通用 worker 执行器、接收远端任务落盘与读模型、任务中心与客户端提交表单、可选工作流配置界面、文档与测试。
- 边界：不引入用户前置的 mode、workflow、workflowId、任务类型或执行模板选择；不改变节点鉴权与传输边界；不自动拆解任务；不保证所有节点都能完成所有任务；已授予后失败默认不自动重试；不把未验证的真实多节点验收说成已通过。

## 领域分析

- 限界上下文：任务提交与执行路由。任务源节点拥有任务记录；每个节点通过自己的执行器判断能否完成；只有本机不能完成时才向已关联节点发 offer。
- 统一语言：通用任务（work）是默认任务类型；本机不能完成由执行器以 `WORK_CANNOT_HANDLE` 或本机执行器不可用表达；接收代执行任务（origin=remote）是节点从其他源节点收到的任务副本。
- 职责：`NodeService` 负责任务生命周期、本地优先、自动转发、接收远端记录；`createDshWorkRunner` 负责以 DSH standard preset Agent 执行通用任务并收集交付物；`TaskCenter` 负责来源与脱敏读模型；客户端与网页只展示。
- 不变量：提交不需要 mode/workflow；没有执行器或明确 CANNOT_COMPLETE 时才自动转发；本机成功不广播；无候选时任务失败而不是伪造成功；接收任务必须落在 `remote/<sourceNodeId>/<taskId>/` 并可被列表和详情读到；远端任务标出来源节点；结果摘要不回显内部工作区绝对路径；临时凭据只在任务范围内有效。
- 关键流程：提交 title+description → 默认 work 任务 → 本机 work runner 执行 → 成功即结束；本机返回 CANNOT_COMPLETE 或执行器不可用 → 自动 dispatch → 已关联节点按 work 能力接单 → 远端执行与产物上传 → 源任务成功；接收节点保存 task.json/state.json 并投影 originLabel。

## 产品需求

- PR-1 任务提交：`dev_worker_task_submit` 与 DSH 客户端的普通提交只要求标题和描述；不再出现或要求 mode、workflow、workflowId、任务类型或执行模板。
- PR-2 本机优先与自动转发：work 任务先由本机执行器执行；本机返回 CANNOT_COMPLETE 或没有本机执行器时自动向已关联节点发邀请；本机成功不发送邀请；无候选接单时任务以 NO_CANDIDATE_CONNECTED 失败，不生成假结果。
- PR-3 通用执行与回传：节点可通过本机 DSH Agent（standard preset）在隔离工作区完成检查、修改、构建、打包等通用任务；任务带来源节点在节点配置中保存的 Git 仓库地址，接收节点自己配置的 Git 仓库也会合并提供给 worker；执行节点把 deliverables 目录中的文件上传给源节点，任务结果和文件清单可读。
- PR-4 接收任务可见：接收节点任务中心列出收到的远端任务，显示标题、来源节点、接收代执行标签、状态、摘要、错误与可下载的回传产物；重启后仍可读取；旧格式远端状态以占位标题兼容读取且不视为完成。
- PR-5 界面边界：DSH 面板顶层为任务中心、节点配置、工作流配置（可选高级页）；任务中心顶部提供标题/描述提交表单并支持接收任务标签；任务详情与列表以及普通提交表单不展示任务类型、执行模板或执行方式前置项；可选工作流配置页签提供草稿/自检/发布及按已发布工作流执行，工作流只是名称、说明、资源范围与权限申请的可复用定义，执行统一走节点通用 DSH Agent work 执行器且只在当前节点本地执行、不自动转发；任务中心搜索不依赖工作流。
- PR-6 文档与回归：README、设计/行为文档、规格、专项索引与既有需求描述同步；原有 probe/file-echo 兼容与双节点网络回归保持通过。

## 测试项目

| TI | 来源 PR | 验证目标 | 类型 | 主测试层 |
| --- | --- | --- | --- | --- |
| TI-1 | PR-1, PR-2 | 无 mode/workflow 提交会创建 work 任务，本机成功不广播 | 自动化 | 服务集成 |
| TI-2 | PR-2, PR-3, PR-4 | 本机不能时自动转发，接收节点执行、任务中心可见并回传产物 | 自动化 | 双节点 HTTP 集成 |
| TI-3 | PR-3 | 通用任务提示包含 Git 地址与 CANNOT_COMPLETE 约定，摘要不泄露内部路径 | 自动化 | 单元测试 |
| TI-4 | PR-5 | 客户端三页签（含可选工作流配置）、普通任务表单无工作流类型选择、任务标签 | 自动化 | 客户端静态 |
| TI-5 | PR-4, PR-5 | 接收任务投影包含来源节点、接收标签和持久化读取 | 自动化 | 任务中心集成 |
| TI-6 | PR-6 | 新需求、专项、索引与既有要求一致可校验 | 自动化 | 仓库工作流校验 |

## 测试用例

| TC | 来源 TI/PR | Given / When / Then | 对应测试文件 |
| --- | --- | --- | --- |
| TC-1 | TI-1/PR-1,PR-2 | Given 无 mode/workflow 的任务 When 本机执行器完成 Then 任务成功且不向节点广播、不产生远端任务 | `test/work-routing.test.mjs` |
| TC-2 | TI-2/PR-2,PR-3,PR-4 | Given 本机返回 CANNOT_COMPLETE 且已关联 capable 节点 When 执行 Then 自动授予、回传产物、接收列表与任务中心出现带来源的远端任务 | `test/work-routing.test.mjs` |
| TC-3 | TI-3/PR-3 | Given 通用任务提示与含路径的执行摘要 When 构建提示并脱敏 Then 包含仓库和不能完成约定，摘要不含内部绝对路径 | `test/dsh-work-runner.test.mjs` |
| TC-4 | TI-4/PR-5 | Given client.js When 检查界面契约 Then 任务中心、节点配置、工作流配置三页签齐全，有可选工作流配置与执行区；普通任务表单无 workflow 选择，只传标题/描述 | `test/client-panel.test.mjs` |
| TC-5 | TI-5/PR-2,PR-4 | Given 无候选接单和接收节点读取 When 检查状态与投影 Then 不伪造成功、远端任务来源与持久化可见 | `test/work-routing.test.mjs` |
| TC-6 | TI-6/PR-6 | Given 新 REQ/WS 与索引 When 运行 npm run verify Then 规格链、索引与测试引用一致 | `tools/workflow/verify-workflow.test.mjs` |

## 实现方案

- `lib/node-service.mjs`：缺省 workflow 改为 work；移除 mode 强制二选一；work 任务带 autoRoute 与本机 Git 资源快照；带 workflowId 的工作流任务经 admission 归一为 work，资源快照只含工作流选中的资源且不自动转发；runLocalTask 调用 workRunner，收到 WORK_CANNOT_HANDLE 或 WORK_RUNNER_UNAVAILABLE 时切换到 network 调度；接收端保存 task.json/state.json 到 remote 目录，列表与详情合并 remote 任务；offer 携带 work 上下文，产物经源任务文件接口上传。
- `lib/dsh-work-runner.mjs`：使用宿主 ctx.agents.create 和 standard preset；为每个任务创建隔离工作区 Agent；读取 turn 事件、控制超时、识别 CANNOT_COMPLETE、收集 deliverables、脱敏摘要并释放 Agent。
- `lib/task-center.mjs`、`lib/source.mjs`、`lib/web/task-center.js`：远端任务加接收标签、来源节点、来源标签与执行位置，搜索包含来源字段。
- `index.js`、`lib/node-tools.mjs`、`client.js`：注入 work runner 与 Git 资源快照；工具移除 mode/workflow/workflowId 与 workflow list；任务中心加入标题/描述表单；恢复独立的可选“工作流配置”页签与 WorkflowRunPanel（可选按已发布工作流执行）；普通任务表单不加入 workflow 选择。
- 旧 probe/file-echo 与 workflowId 内部流程保留兼容路径，不成为普通任务的前置；旧高级工作流 RPC 不再暴露为普通任务入口。
- 不包含：自动拆任务、自动重试已授予失败、应用级权限提升、传输层加密与对任意 Git 凭据的托管。

## 验证与验收

- 自动命令：`npm run verify`（包含工作流校验、工作流测试、插件测试）。
- 必测：`node --test test/work-routing.test.mjs`、`node --test test/dsh-work-runner.test.mjs`、`node --test test/client-panel.test.mjs`。
- 真实验收：重载运行中的 DSH 插件后，提交只含标题/描述的通用任务，确认本地 DSH Agent 执行并回传产物；打开任务中心确认三页签（含可选工作流配置）与标题/描述提交表单；Linux 节点在线并更新到同一版本后，提交本机无法完成的任务，确认自动转发、Linux 接单执行、源节点成功收到产物且 Linux 任务中心显示来源、状态与结果。
- 通过标准：上述自动化全部通过；本地通用任务真实执行成功且摘要不含内部路径；接收侧任务可见；Linux 真实链路依据实际在线环境验收，离线时不得声称通过。
