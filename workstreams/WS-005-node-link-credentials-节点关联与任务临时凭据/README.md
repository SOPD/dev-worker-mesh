---
id: WS-005
name: node-link-credentials
zhName: 节点关联与任务临时凭据
status: accepted
priority: P1
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261223-007-node-link-credentials.md
related:
  - docs/DESIGN.md
  - WS-001
blockedBy: []
nextAction: 保持节点关联与凭据回归；如之后有可用的真实浏览器控制，再补一次节点互联卡片视觉复查
resumeCondition: 修改节点关联、互联口令或任务临时凭据协议，或需要补视觉验收时恢复
updatedAt: 2026-12-23
---

# [已验收] 节点关联与任务临时凭据（node-link-credentials）

## 目标与范围

为每个节点提供独立互联口令、节点配置页的关联管理与重启重连；节点间协议按关联凭据鉴权；任务分派和回源使用有期限、按任务范围生效的临时凭据；已建立关联不随临时凭据过期断开。

## 当前状态

- 已完成：节点互联口令独立生成、显式读取与轮换；节点配置页“节点互联”区展示本机地址、口令状态、关联节点列表，支持显示/复制/轮换口令以及添加、测试、移除关联。
- 已完成：单向输入对方地址和互联口令后双方交换并保存独立关联凭据；offer 与 attempt 临时凭据按任务尝试鉴权、有期限且终态失效；任务凭据过期不撤销长期关联；节点协议已按路由鉴权，人工网页口令与节点凭据分离。
- 自动化通过：`npm test` 40 项通过（含 `test/node-linking.test.mjs` 6 项、`test/node-network.test.mjs` 7 项、`test/client-panel.test.mjs` 2 项）；`npm run verify` 通过，工作流校验 7 个 REQ、5 个专项，工作流测试 2 项通过。
- 真实 DSH 无头 Web 验收通过（隔离 DSH_HOME 的 `dev-worker-verify-web` profile）：通过认证后的 DSH Web RPC 完成 `nodeConfiguration.get`（只返回 `linkTokenConfigured: true`）和监听应用；`nodeLink.reveal` 仅在显式调用时返回口令；一个临时 NodeService 用对方地址和互联口令发起 `nodePeers.add` 后，双向凭据、`nodePeers.list` 和 `nodePeers.test` 均正常。
- 真实 DSH 网络任务：由真实 DSH 节点通过 `node.task.submit` 发起 network probe，临时节点完成执行并回源，任务成功并返回所配探针文本；轮换互联口令后旧口令发起关联返回 401，已有关联的测试仍在线；`nodePeers.remove` 后原关联凭据访问节点协议返回 401；隔离节点目录扫描未发现互联口令或关联凭据明文。
- 真实 DSH 认证页面实际下发的插件客户端模块包含“节点互联”区及 `nodePeers.list/add/test/remove`、`nodeLink.reveal/rotate` 调用。
- 验证限制：本会话 `cua.getCapabilities()` 两次返回 `NATIVE_IO: Writing a helper request failed`，没有真实浏览器点击、截图或明暗主题视觉检查；UI 仅由源码契约测试与 DSH 实际下发模块验证。隔离验收入口和临时数据均已清理。
- 真实 DSH 中未单独重复的重启/到期细项由自动化 TC-2、TC-3、TC-6 覆盖并通过；节点通信仍不提供传输加密。

## 交接记录

- 2026-12-23：用户确认设计并开始实施；新增 REQ-20261223-007 与本专项。
- 2026-12-23：完成节点互联口令、关联凭据交换、节点协议鉴权、offer/attempt 临时凭据及其生命周期；`test/node-linking.test.mjs` 与节点网络测试覆盖 TC-1 至 TC-6。
- 2026-12-23：完成 `client.js` 节点配置页“节点互联”区、管理 RPC 和源码契约测试 TC-7；文档同步节点鉴权仍不含传输加密的边界。
- 2026-12-23：最终 `npm run verify` 通过，插件测试 40 项、工作流测试 2 项通过。
- 2026-12-23：完成隔离真实 DSH 无头 Web 的两节点关联、网络任务回源、口令轮换、移除撤销验收；真实浏览器视觉验收因 CUA helper 不可用未进行。
- 2026-12-23：最终只读 UI/UX 复核无阻断；已修测试连接失败改用错误提示、移除前确认，以及口令读取/轮换/复制的忙碌与显示边界，并复跑测试。
