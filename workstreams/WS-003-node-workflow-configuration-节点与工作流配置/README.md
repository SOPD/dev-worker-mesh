---
id: WS-003
name: node-workflow-configuration
zhName: 节点与工作流配置
status: active
priority: P1
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261223-004-node-configuration.md
  - specs/dev-worker-mesh/requirements/REQ-20261223-005-workflow-capabilities.md
related:
  - docs/DESIGN.md
blockedBy: []
nextAction: 在真实 DSH 中重新打包加载后验收：工作流配置页签无执行模板下拉，按已发布工作流任务由通用 DSH Agent 在本节点执行；普通任务表单仍无工作流选择
resumeCondition: 获得真实 DSH/浏览器验收结果，或在迁移旧修复流水线时恢复
updatedAt: 2026-12-24
---

# [进行中] 节点与工作流配置（node-workflow-configuration）

## 目标与范围

把节点自身能力作为独立配置域，建立节点配置、资源、模型、检查和应用生命周期；工作流作为节点的可发布定义，只引用节点资源并申请不超过节点上限的动作。

## 关联需求

- `specs/dev-worker-mesh/requirements/REQ-20261223-004-node-configuration.md`
- `specs/dev-worker-mesh/requirements/REQ-20261223-005-workflow-capabilities.md`

## 当前状态

- 已完成：节点配置领域与持久化、默认 8657 和回环访问、口令生成与轮换、模型真实探测与诊断回退、资源只读探测、授权求交，以及独立可选“工作流配置”页签的草稿/检查/发布与显式按已发布工作流执行；工作流没有任务类型或执行模板，按已发布工作流的任务归一为通用 work 任务，统一由节点 DSH Agent work 执行器执行、只使用工作流选中的资源、只在当前节点本地执行且不自动转发；权限求交与自检只作用于检查、发布和准入，执行层没有强制动作白名单，写入与发布类动作只以提示约束。
- 已完成：AI 描述生成受资源和动作白名单约束，只能从节点现有资源和动作中组合草稿。
- 已完成：彻底删除“执行模板/templateId”概念（WORKFLOW_TEMPLATES、resource-summary 执行分支、workflowRunner、UI 模板下拉与探针回复字段）；旧持久化记录中残留的 templateId 在下次保存时丢弃，已保存工作流记录保留。
- 真实运行：重新加载 DSH 插件后 8790 已关闭、127.0.0.1:8657 已监听，直接回环请求 `/api/tasks` 返回 200；运行时生效修订为 127.0.0.1:8657，启动自检 `ok=true`、`canStart=true`、模型绑定可用（实际最小模型调用通过），真实探针任务成功返回配置文本。默认仅监听回环，未直接暴露到局域网。
- 界面回归：`client.js` 节点配置面板曾混入单独一行 `+`，已移除并保留 `test/client-panel.test.mjs` 回归检查。按用户反馈已恢复独立可选的“工作流配置”页签与按已发布工作流执行区，并删除其中的“执行模板”下拉与探针回复字段；普通任务中心仍只填标题/描述，不出现工作流选择，节点配置页保留。
- 已删除：旧修 BUG 流水线按 REQ-20261223-006 整体删除，不再迁移；节点资源与工作流是唯一授权来源。
- 未完成：写入型动作的统一执行层和外部平台真实验收尚未完成。
- 下一步：在 DSH 中验收新页面和访问方式。
- 恢复条件：见 frontmatter `resumeCondition`。

## 交接记录

- 2026-12-23：新增两个 REQ 和节点/工作流领域模块，独立页面已替换原节点服务入口；旧修复流程暂以“旧修复流程”保留并标明不参与新配置。
- 2026-12-23：按 REQ-20261223-006 删除旧修复流水线、旧 BF 任务与旧运行数据；不再迁移旧授权来源。
- 2026-12-24：按 REQ-20261224-008 将工作流与普通任务解耦，普通任务中心不提供工作流类型选择。随后按用户反馈恢复可选“工作流配置”页签（含旧工作流配置和可选执行区）；普通任务提交仍保持标题/描述。
- 2026-12-24：按用户反馈彻底删除“执行模板/任务类型/templateId”概念：工作流改为名称+说明+资源范围+权限申请的可复用定义，admit 归一为通用 work 任务并携带仍存在于生效配置中的资源范围快照；执行统一走 createDshWorkRunner，只在当前节点本地执行、不自动转发（admit 拒绝 network 模式）。自检新增模型绑定可用与选中资源仍存在校验；测试与文档同步。
