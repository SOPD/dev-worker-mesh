---
id: WS-001
name: mesh-networking
zhName: 多节点组网与调度
status: accepted
priority: P1
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261222-001-node-task-service.md
  - specs/dev-worker-mesh/requirements/REQ-20261222-002-direct-peer-task-network.md
related:
  - docs/DESIGN.md
  - WS-005
  - WS-006
blockedBy: []
nextAction: 保持当前单端口节点任务与一跳回源基线；节点鉴权由 WS-005 接续（仍无传输加密），后续按独立 REQ 扩展 SVN/发布动作或真实多主机部署
resumeCondition: 收到新的需求或真实验收环境变化时恢复
updatedAt: 2026-12-23
---

# [已验收] Mesh 多节点组网与调度（mesh-networking）

## 目标与范围

提供单端口节点任务服务、任务 UUID 文件目录、动态直连节点和原子任务协作。

实现范围：

- 一个节点一个 HTTP 端口和一个任务根目录；
- 通用任务、探针、任务页面、人工/节点文件上传下载和可选访问口令；
- 动态直接节点持久化、启动重连；
- 多跳任务邀请、过期/跳数/去重控制；
- 候选节点直连源节点接受，源节点唯一授予；
- 执行节点直接回传结果和产物；
- 结构化失败报告；源节点不做 AI 拆解。

不包含：节点传输加密、多跳结果/文件中继、中间节点拆任务、全局能力目录、每任务独立端口、独立于 DSH 的守护进程；节点互联鉴权由 WS-005 接续。

## 关联需求

- `specs/dev-worker-mesh/requirements/REQ-20261222-001-node-task-service.md`
- `specs/dev-worker-mesh/requirements/REQ-20261222-002-direct-peer-task-network.md`

设计基线见 [docs/DESIGN.md](../../docs/DESIGN.md)。

## 当前状态

- 已完成：节点任务核心、单端口 HTTP 路由、任务页面、探针、文件流式上传与 Range 下载、可选访问口令。
- 已完成：动态节点记录、任务邀请多跳转发、过期和跳数控制、唯一授予、直连结果及文件回源、节点重启重连。
- 已完成：DSH 工具、QQ 探测入口和网页入口复用同一节点任务服务。
- 验证：插件与节点测试 33 项通过，工作流测试 2 项通过；本地 DSH `dev-worker-verify` profile 已安装当前仓库 Bundle。
- 真实 DSH 验收：DSH 会话调用 `dev_worker_task_submit` 创建 `helloword` 探针，返回 `taskId=1bed8375-7041-43d6-91e0-cfb5cc78c92d`、`status=succeeded`、`reply=好`、`pageUrl=http://192.0.2.118:8790/tasks/1bed8375-7041-43d6-91e0-cfb5cc78c92d`；DSH 随后执行 HTTP 请求确认状态码 200，页面包含任务号和 `helloword`。
- 未完成并明确后续处理：真实多主机/跨 NAT 部署、节点传输加密、SVN 与其他外部动作适配器。

## 已确认设计

- 节点是网络服务；DSH 当前是宿主、工具入口和模型访问适配器。
- 发起任务的节点是源节点，也是唯一用户入口、任务写者和结果接收者。
- 任务邀请可以沿动态节点联系多跳转发；中间节点不拆任务、不代接受、不汇总。
- 候选节点必须直连源节点才能确认接受；授予、结果和产物都走直连，不经过中间节点。
- 动态建立的直连与手工配置连接保存为同一种节点记录；重启后双方尝试重连。
- 任务文本、源节点评估、输入文件清单和下载地址属于邀请；文件字节经源节点任务目录上传下载，不随邀请传播。
- 节点协议使用节点互联口令、节点关联凭据和任务临时凭据鉴权，仍不提供传输加密；人工入口使用独立访问口令（由 WS-005 与 REQ-20261223-007 接续）。
- 源节点不进行 AI 拆解；失败后返回稳定错误码，由用户或会话 AI 决定是否拆成多个独立任务。

## 交接记录

- 2026-12-23：完成 REQ-20261222-001 和 REQ-20261222-002 的实现与自动化验证；新增 `lib/node-service.mjs`、`lib/node-http.mjs`、`lib/node-tools.mjs` 及对应测试。
- 2026-12-23：在本地 DSH `dev-worker-verify` profile 安装 `link:<本地仓库绝对路径>`，确认 Bundle 出现在 profile bundles 中。
- 2026-12-23：真实 DSH 会话通过 `dev_worker_task_submit` 完成探针任务，并通过 shell 访问同一端口任务页验证 HTTP 200 和任务内容；未进行真实多主机部署。
- 2026-12-23：最终代码复验：DSH 创建探针任务 e33d4fe8-f1f0-406a-b59b-f26b7c9b6006，返回 succeeded / 好，任务页 HTTP 200 且包含任务号和 helloword。未进行真实多主机部署。
- 2026-12-23：DSH 设置主面板已默认切换到节点任务页，新增节点状态、提交表单、任务列表、失败报告和任务页链接；桌面 DSH 已重启并在新进程内监听节点端口，`/tasks` 返回新任务页。
- 2026-12-23：按 REQ-20261223-006 删除旧修 BUG 流水线、旧 BF 任务和旧运行数据；本专项只覆盖节点任务核心。
