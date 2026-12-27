# 交接说明 · 工作流匹配与本机轻量适配推断

本轮主体实现已完成，自动化测试最后一次完整运行结果：`npm test` → 200 tests / 200 pass / 0 fail。

## 已完成

- 任务会话插件简报与统一术语（`lib/mesh-briefing.mjs`、`lib/dsh-work-runner.mjs`）：单轮通用 work 与 flow 节点提示都注入术语、worker 边界、执行节点本机环境/资源/已发布工作流摘要、工作流匹配提示和不探索/未匹配立即 `CANNOT_COMPLETE`/不自行转发/不泄露凭据规则。任务描述最长 20000 字完整保留，默认提示预算提高到 48000 并保护尾部规则。
- 轻量本机适配推断（`lib/dsh-fit-assessor.mjs`、`index.js`）：直接调用 `ctx.get('llm').stream()` 的单轮无工具请求，不创建 Agent 会话；返回 `verdict: local|forward`、`workflowMatched`、匹配工作流字段与原因。模型/超时/非法输出统一 `FIT_ASSESSMENT_FAILED`，失败不广播。测试使用假 LLM。
- 固定广播与路由历史（`lib/node-service.mjs`、`lib/node-http.mjs`）：广播目标 = 有 `baseUrl` 的当前全部关联节点 − 当前路由历史；包含 `online=false`、无最大跳数；包装 `routeHistory`，协议版本 2，来源节点须与历史末项一致；按 `offerId` 去重。源节点和候选节点的适配推断、失败不转发、候选 `SOURCE_UNREACHABLE` 不误转发均已覆盖。
- 两个时间（`lib/node-service.mjs`、`lib/node-tools.mjs`）：`taskDeadlineMs`（默认 2h，创建时固化 `expiresAt`）与 `selectionMs`（默认 30s，可按节点/任务覆盖）。offer 凭据、attempt 凭据、seenOffers、接受窗口、排队与执行截止全部使用同一个 `expiresAt`。遴选窗口内排队，到点按 `selfChecked` 优先否则最早唯一授予；窗口结束后首个有效 accept 立即授予，后续拒绝；无目标立即失败，到期无人获授 `NO_CANDIDATE_CONNECTED`。已移除 `offerTtlMs`、`acceptDecisionMs`、`maxHops`。
- 工作流匹配标志：任务 spec 与读模型输出 `workflowMatched`（true/false/null 未知）、`matchedWorkflowName`、`workflowMatchLabel`；网页与 DSH 面板列表/详情展示三态徽标。仅提示/展示，不做代码硬拦截；是否执行仍由适配推断 verdict 决定。显式 workflowId 任务记 true，内置 probe/file-echo 未知。
- 任务写入时序：`waitForTask` 对已到终态但仍有在途写入的任务等待写入链完成；`saveTask` 按 taskId 串行；`dispose()` 等待在途任务与 seenOffers 写入，避免清理竞争。`test/node-network.test.mjs` 清理改为先关闭服务、等待 dispose、再带重试删临时目录。
- 终态写入竞态：`waitForTask` 在读取写入链与读取任务状态之间循环重检最新写入链，避免终态刚更新时返回后仍有 `state.json` 在写；新增延迟写入回归测试，`work-routing` 重复运行不再出现清理 `ENOTEMPTY`。
- 超长任务描述：适配推断 user 载荷的描述上限提高到 20000 字，与 worker 提示和任务受理上限一致；新增末尾目标信息保留与超限截断测试。
- DWMWorkspace 归组：不再在 `workspaceRegistry` 尚未 ACTIVE 时提前 `create`，改由严格读取与 `ctx.inject(['workspaceRegistry'], ...)` 在服务就绪后查找/创建；复用同目录已有工作区，并经 registry API 清理其余会话为空的 `DWMWorkspace` 重复项。新增未就绪不创建、就绪后补归组与重复项清理回归测试。
- 文档同步：`README.md`、`docs/DETAIL.md`、`specs/dev-worker-mesh/SPEC.md`、`AGENTS.md`（目录地图与概述）、`lib/node-tools.mjs` 描述、`locale/zh.json`、`locale/en.json`、`package.json` 描述。
- 验收测试：`test/fit-assessor.test.mjs` 新增；`test/work-routing.test.mjs` 新增源/候选适配 local、forward、error、多跳与标志传播用例；`test/node-network.test.mjs` 重写 20 例；新增任务中心三态读模型、网页/面板渲染测试。

## 回去后必须继续做

1. **同步 `testbed/podman/**` 文档并实际跑容器测试床。** 本轮已迁移 `testbed/podman/node/agent.mjs`、`lib/lab.mjs`、所有 `cases/*.mjs` 到新协议（旧字段 grep 无残留，全部通过 `node --check`），但测试床文档仍描述旧 `offerTtlMs/acceptDecisionMs/maxHops/hopCount/previousHop` 与旧术语：`testbed/podman/README.md`、`ARCHITECTURE.md`、`TEST_STRATEGY.md`、`CASE_CATALOG.md`、`TRACEABILITY.md`、`DESIGN_REVIEW.md`、`RESULTS.md`。请按迁移后的 use case（尤其 ROUTE-001/002/003/007 的固定广播、路由历史、无跳数、统一过期/遴选语义）同步文档，标注历史 RESULTS 不是新协议结果，然后在有 Podman 的环境运行 `npm run test:podman` 并根据真实结果修复。**本轮未运行 Podman 测试床，不能视为通过。**
2. **真实 DSH 环境手工验收。** 假 LLM/假 DOM 测试已通过，但尚未在真实 DSH GUI/真实模型上跑一次：加载插件 → 新任务触发 `fitAssessor` 的真实 `llm.stream` → 观察 local/forward 与 `workflowMatched` 标志 → 两台节点验证固定广播/遴选/统一到期。重点确认真实模型是否稳定返回要求的 JSON，以及推理模型/不同 provider 的流结束块形状。
3. **复核额外的界面改动。** 任务中心网页脚本/样式除“工作流匹配”徽标外，还包含紧凑任务卡片与列表/详情独立滚动等并行写入的界面优化（已有独立提交 `ffc58f7 feat(web): compact task list with independent scrolling`）；对应 `test/web-task-center.test.mjs`、`test/client-panel.test.mjs`、`test/icon-brand.test.mjs` 当前通过。如需缩减范围可单独 review/回退该提交，保留徽标三态相关行即可。

## 已有验证与边界

- 最终 `npm test`：200/200 通过；路由/节点/适配/简报/界面测试均在套件内。
- `testbed/podman` 仅做了静态 `node --check` 与旧字段 grep，未运行 Podman。
- 本轮没有修改真实节点运行数据；运行数据不在仓库中。
- 轻量推断是提示词约束而非硬机制：`workflowMatched` 只记录/展示，源码没有基于该布尔值拦截执行；若后续要强制，需要另行设计硬门禁与失败语义。
