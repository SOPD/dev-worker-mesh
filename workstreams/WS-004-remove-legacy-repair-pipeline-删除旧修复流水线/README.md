---
id: WS-004
name: remove-legacy-repair-pipeline
zhName: 删除旧修复流水线
status: review
priority: P1
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261223-006-remove-legacy-repair-pipeline.md
related:
  - docs/DESIGN.md
blockedBy: []
nextAction: 重载 DSH 插件并确认面板为任务中心 / 节点配置 / 工作流配置三页签，旧修复流程页不存在，任务列表只有节点任务与接收的远端任务
resumeCondition: 收到 DSH 面板实际显示结果或旧流程残留反馈时恢复
updatedAt: 2026-12-24
---

# [进行中] 删除旧修复流水线（remove-legacy-repair-pipeline）

## 目标与范围

旧单机修 BUG / 自动验证流水线与节点资源、工作流授权模型不兼容，按项目规则不做迁移和适配，直接删除旧实现、旧界面入口、旧运行数据与旧凭据，只保留节点任务、节点配置与工作流。

## 当前状态

- 已删除：旧 `PipelineService`、旧 Worker/Git/适配器、旧反馈服务与网页提交入口、DSH 面板“旧修复流程”页签、旧工具与旧 RPC。
- 任务中心、网页任务中心与 DSH 面板只读 `NodeService` 的 UUID 节点任务（含接收的远端任务副本）。
- 已删除 DSH 数据目录中的旧 `state.json`、`jobs/`、`artifacts/` 与旧 `code-auth-*` 凭据；`node/` 保留。
- 自动验收：npm test 全部通过（33 项），npm run verify 通过；旧模块、旧工具与旧测试引用已清理。
- 真实 HTTP 验收：`GET /`、`/app.js`、`/api/tasks` 正常，5 个任务全部 `type=node`；`/api/tasks/BF-...` 与 `POST /api/feedback` 返回 404；运行目录只剩 `node/`。Chrome 无界面截图确认网页只列节点任务。
- 真实插件重载：经 plugin_manager 停用/启用 bundle 后，DSH 工具与 Skill 已是节点任务版（旧 `dev_worker_mesh_*` 工具与旧 Skill 内容已消失）。
- 待完成：刷新 DSH 页面后确认插件面板为“任务中心 / 节点配置 / 工作流配置”三页签，旧修复流程页签不存在且普通任务表单无工作流选择，再把状态更新为 accepted/verified。

## 交接记录

- 2026-12-23：新建 REQ-20261223-006 与 WS-004；开始按“旧实现和旧工作记录不迁移、不兼容就删除”的规则清理。
- 2026-12-24：主面板按 REQ-20261224-008 移除旧流程页；随后按用户反馈恢复可选“工作流配置”页签，顶层为任务中心、节点配置与工作流配置，旧流程页仍不存在。
