# 专项工作索引

> 本文件由 `npm run workstreams:index` 生成；不要手工编辑。

| ID | 英文名 | 中文名 | 状态 | 优先级 | 下一步 | 关联需求 |
| --- | --- | --- | --- | --- | --- | --- |
| WS-001 | mesh-networking | 多节点组网与调度 | 已验收 | P1 | 保持当前单端口节点任务与一跳回源基线；节点鉴权由 WS-005 接续（仍无传输加密），后续按独立 REQ 扩展 SVN/发布动作或真实多主机部署 | specs/dev-worker-mesh/requirements/REQ-20261222-001-node-task-service.md, specs/dev-worker-mesh/requirements/REQ-20261222-002-direct-peer-task-network.md |
| WS-002 | unified-task-center | 统一任务中心 | 待验收 | P1 | 在重载后的 DSH 面板确认任务中心、节点配置与工作流配置三页签（工作流为可选高级页）、接收的远端任务来源标签和标题/描述提交表单；确认后把 WS-002/REQ-20261223-003 更新为 accepted/verified | specs/dev-worker-mesh/requirements/REQ-20261223-003-unified-task-center.md |
| WS-003 | node-workflow-configuration | 节点与工作流配置 | 进行中 | P1 | 在真实 DSH 中重新打包加载后验收：工作流配置页签无执行模板下拉，按已发布工作流任务由通用 DSH Agent 在本节点执行；普通任务表单仍无工作流选择 | specs/dev-worker-mesh/requirements/REQ-20261223-004-node-configuration.md, specs/dev-worker-mesh/requirements/REQ-20261223-005-workflow-capabilities.md |
| WS-004 | remove-legacy-repair-pipeline | 删除旧修复流水线 | 待验收 | P1 | 重载 DSH 插件并确认面板为任务中心 / 节点配置 / 工作流配置三页签，旧修复流程页不存在，任务列表只有节点任务与接收的远端任务 | specs/dev-worker-mesh/requirements/REQ-20261223-006-remove-legacy-repair-pipeline.md |
| WS-005 | node-link-credentials | 节点关联与任务临时凭据 | 已验收 | P1 | 保持节点关联与凭据回归；如之后有可用的真实浏览器控制，再补一次节点互联卡片视觉复查 | specs/dev-worker-mesh/requirements/REQ-20261223-007-node-link-credentials.md |
| WS-006 | simple-auto-work-tasks | 无类型自动任务 | 待验收 | P1 | Linux 节点恢复在线并更新到当前包后，完成真实自动转发验收；确认后把 REQ-20261224-008 与 WS-006 更新为 verified / accepted | specs/dev-worker-mesh/requirements/REQ-20261224-008-simple-auto-work-tasks.md |
| WS-008 | unified-node-graph-icon | 节点拓扑品牌图标统一 | 进行中 | P2 | 在可操作 DSH 桌面窗口时补查插件行、详情页、全局侧边栏与设置弹窗分区新图标；已完成主图标 30/36px 与任务中心新资源真实渲染，待确认真实显示后把 REQ-20261224-010 与 WS-008 更新为 verified / accepted | specs/dev-worker-mesh/requirements/REQ-20261224-010-icon-unify-node-graph.md |
