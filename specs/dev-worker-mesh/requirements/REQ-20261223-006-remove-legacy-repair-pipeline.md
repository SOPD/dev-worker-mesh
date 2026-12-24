---
id: REQ-20261223-006
title: 删除旧修复流水线及其不兼容运行数据
domain: dev-worker-mesh
mode: standard
type: refactor
status: implementing
realAcceptanceRequired: true
workstream: WS-004
---

# 删除旧修复流水线及其不兼容运行数据

## 业务需求

- 目标：旧单机修 BUG / 自动验证流水线（PipelineService、BF 任务、旧流程配置与旧工作记录）无法直接迁入节点资源与工作流模型；按“开发期不兼容旧数据/旧接口、直接删除旧运行数据”的项目规则，整条旧实现与运行数据直接删除。
- 成功标准：DSH 面板不再出现“旧修复流程”页签，任务中心只展示节点任务与接收的远端任务；插件不再注册旧流水线工具与 RPC；旧运行数据（state.json、jobs/、artifacts/）和旧流水线凭据被清理；节点配置与节点任务继续可用。
- 范围：client.js 的旧流程页面与旧操作入口、index.js 的旧工具/RPC/服务装配、旧流水线模块、网页任务中心的旧任务类型与旧反馈提交入口、相关测试与文档。
- 边界：不改节点任务服务、节点配置、工作流模型与节点协议；不写迁移层或兼容接口；不删除 node/ 下的节点任务与节点配置。

## 领域分析

- 限界上下文：插件界面与运行数据。旧流水线以 `state.json` 中的 `pipelines`、`jobs`、`drafts` 和旧凭据引用为持久化形态，与新节点配置的 `node/` 数据不兼容。
- 职责：删除旧实现后，`NodeService` 是唯一任务来源，`TaskCenter` 只投影 UUID 节点任务（含接收的远端任务副本），`WebTaskServer` 只提供任务查看与节点 API，DSH 面板只保留任务中心、节点配置与可选工作流配置。
- 关键不变量：旧 BF 任务号不再可读取；旧页面入口与旧 RPC 方法不存在；旧任务记录和旧凭据不残留在界面或运行状态中；`node/` 运行数据保持原样。
- 关键流程：删除旧代码接线 → 删除旧运行数据 → 重载插件 → DSH 面板不再有旧页签，任务列表只含节点任务。

## 产品需求

- PR-1 DSH 面板：顶层为“任务中心”“节点配置”“工作流配置”（可选高级页）；删除“旧修复流程”页签、旧流程编辑表单、旧来源/限制/反馈设置与旧任务管理动作。普通任务提交不出现工作流选择。
- PR-2 DSH 工具与 RPC：只保留节点任务工具（`dev_worker_task_submit`、`dev_worker_task_status`、`dev_worker_peer_add`）与节点配置/任务中心/工作流配置 RPC（工作流 RPC 仅用于可选工作流页签）；删除 `dev_worker_mesh_*`、`dev_worker_workflow_list` 旧工具与 `pipeline.*`、`job.*`、`onboarding.*` 等旧 RPC。
- PR-3 网页任务中心：只展示节点任务，移除自动验证/修复/演练类型和“提交修复问题”表单及 `POST /api/feedback`；旧 BF 任务号在网页和 DSH 都返回明确的不存在错误。
- PR-4 数据清理：删除 DSH 数据目录 `dsh-dev-worker-mesh/` 下的 `state.json`、`jobs/`、`artifacts/` 及旧流水线凭据；保留 `node/`。
- PR-5 自动化与文档：相关测试改为节点任务单一来源，客户端契约测试确认旧页签消失；文档、需求与专项记录同步为当前实现。

## 测试项目

| TI | 来源 PR | 验证目标 | 类型 | 主测试层 |
| --- | --- | --- | --- | --- |
| TI-1 | PR-1 | 客户端包含任务中心、节点配置与工作流配置三页签；旧流程消失，普通任务表单无工作流选择入口 | 自动化 | 客户端静态 |
| TI-2 | PR-2 | 任务中心 RPC 只接受节点任务；旧 BF 任务号查不到 | 自动化 | 服务集成 |
| TI-3 | PR-3 | 网页只显示节点任务，旧反馈提交与旧类型不再存在，鉴权与下载保持 | 自动化加真实环境 | HTTP 集成 |
| TI-4 | PR-4 | 删除旧运行数据后插件启动只读 node/，旧记录不再出现 | 自动化加真实环境 | 启动验收 |
| TI-5 | PR-5 | 规格、专项与当前实现文档同步 | 自动化 | 仓库工作流校验 |

## 测试用例

| TC | 来源 TI/PR | Given / When / Then | 对应测试文件 |
| --- | --- | --- | --- |
| TC-1 | TI-1/PR-1 | Given client.js When 检查源码 Then 无旧修复流程页签，任务中心、节点配置与工作流配置三页签齐全，普通任务表单无工作流选择 | `test/client-panel.test.mjs` |
| TC-2 | TI-2/PR-2 | Given 节点任务 When 读取任务列表、详情与文件 Then 正常；BF 旧任务号返回 TASK_NOT_FOUND | `test/task-center.test.mjs` |
| TC-3 | TI-3/PR-3 | Given 网页任务中心 When 打开页面、查询接口与旧提交地址 Then 只有节点任务、旧提交入口 404、登录限制仍生效 | `test/web-task-center.test.mjs` |
| TC-4 | TI-3/PR-3 | Given 节点任务 When 网页登录后查看列表与详情 Then 可读可下载，旧类型标签不出现 | `test/web-task-center.test.mjs` |
| TC-5 | TI-4/PR-4 | Given node/ 数据 When 启动节点服务与 Web 服务 Then 节点任务存在，旧 BF 记录不再出现 | `test/node-service.test.mjs` |
| TC-6 | TI-5/PR-5 | Given 仓库规格、专项与索引 When 运行 npm run verify Then 校验通过且引用一致 | `tools/workflow/verify-workflow.test.mjs` |

## 实现方案

- 删除 `lib/service.mjs`、`lib/worker.mjs`、`lib/git.mjs`、`lib/adapters.mjs`、`lib/feedback-server.mjs`、`lib/feedback-page.mjs` 与旧 `test/service.test.mjs`。
- `lib/task-center.mjs` 只从 `NodeService` 取任务，删除 BF 任务分支、旧阶段/步骤字段和旧产物解析；`lib/web-server.mjs` 由原反馈服务收敛为只含节点路由、任务中心页面、登录与任务读接口。
- `index.js` 只构造 `NodeService`、`NodeConfiguration`、`TaskCenter` 与 `WebTaskServer`，注册节点工具、节点配置与工作流 RPC；Skill 改为节点任务用法。
- `client.js` 删除旧 PipelineService 编辑器、旧来源/反馈/限制/密钥组件和旧任务中心分支；`lib/web/` 删除旧类型页签与提交表单及其脚本。
- 删除 DSH 数据目录内旧 `state.json`、`jobs/`、`artifacts/` 与 `dsh-dev-worker-mesh/code-auth-*` 凭据，保留 `node/`。
- 更新 `README.md`、`docs/DESIGN.md`、`docs/DETAIL.md`、`AGENTS.md`、`package.json`、`locale/` 与相关 REQ/专项。

## 验证与验收

- 自动命令：`npm run verify`（工作流校验、工作流测试、插件测试）。
- 真实环境：重载 DSH 插件后确认 DSH 面板包含任务中心、节点配置与工作流配置三个页签，任务中心只有节点任务（含接收的远端任务）；`GET /api/status` 与任务页面正常；旧 state.json/jobs/artifacts 不存在。
- 通过标准：旧页签、旧任务、旧工具与旧运行数据都不再出现；节点配置、工作流发布与探针任务回归通过。
