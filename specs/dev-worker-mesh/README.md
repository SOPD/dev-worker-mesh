# dev-worker-mesh 领域

本领域负责 `dsh-dev-worker-mesh` 插件的节点任务、节点配置与通用执行能力：

- 单端口节点任务服务、UUID 任务目录、通用任务执行与任务文件上传下载；
- 本机优先的通用任务、做不了时自动转发、接收节点任务可见与结果回传；
- 动态直接节点、任务邀请多跳转发、直连源节点接受和结果回传；
- 节点配置：模型、工作区、资源与授权上限、节点互联口令与节点关联；
- 可选的高级工作流定义与授权校验（独立“工作流配置”页签，不再是普通任务的前置或普通任务表单选项）；
- 统一任务中心、网页任务查看与文件下载。

设计说明见 [docs/DESIGN.md](../../docs/DESIGN.md)，专项交接见 [WS-001](../../workstreams/WS-001-mesh-networking-多节点组网与调度/README.md)、[WS-002](../../workstreams/WS-002-unified-task-center-统一任务中心/README.md)、[WS-003](../../workstreams/WS-003-node-workflow-configuration-节点与工作流配置/README.md)、[WS-004](../../workstreams/WS-004-remove-legacy-repair-pipeline-删除旧修复流水线/README.md)、[WS-005](../../workstreams/WS-005-node-link-credentials-节点关联与任务临时凭据/README.md)、[WS-006](../../workstreams/WS-006-simple-auto-work-tasks-无类型自动任务/README.md) 与 [WS-008](../../workstreams/WS-008-unified-node-graph-icon-节点拓扑品牌图标统一/README.md)。

## 需求索引

| REQ | 模式 | 状态 | 摘要 |
| --- | --- | --- | --- |
| REQ-20261222-001 | standard | verified | 单端口通用节点任务、探针、文件服务和可选访问口令 |
| REQ-20261222-002 | standard | verified | 动态节点邀请转发、直连源节点接受与产物回传 |
| REQ-20261223-003 | standard | implementing | DSH 面板与网页端统一节点任务中心、查询与文件下载 |
| REQ-20261223-004 | standard | implementing | 节点配置修订、模型与资源自检、默认监听和访问边界 |
| REQ-20261223-005 | standard | implementing | 可选高级工作流定义（无任务类型/执行模板）、权限收窄、检查与发布（独立配置页签） |
| REQ-20261223-006 | standard | implementing | 删除旧修复流水线及其不兼容运行数据 |
| REQ-20261223-007 | standard | verified | 节点互联口令、节点关联与任务级临时凭据 |
| REQ-20261224-008 | standard | implementing | 无类型通用任务：本机优先执行、自动转发、接收任务可见与产物回传 |
| REQ-20261224-010 | light | implementing | 统一插件与任务中心的节点拓扑品牌图标 |

## 领域边界

- 不修改 DSH 核心；插件通过 Cordis 扩展、工具、RPC 和 DSH 凭据服务接入。
- 不把 DSH 运行时状态、工作区、凭据或第三方依赖放入仓库。
- 节点协议使用节点互联口令、节点关联凭据与任务临时凭据鉴权，不提供传输加密，按可信局域网或 VPN 处理；人工网页使用独立访问口令。
- 不兼容的旧实现与旧运行数据直接删除，不写迁移或兼容层。
- 涉及真实 QQ/网页/多节点的验收，以实际环境结果为准，模拟测试只证明接口与行为。
