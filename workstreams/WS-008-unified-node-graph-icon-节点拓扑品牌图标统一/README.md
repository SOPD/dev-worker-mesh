---
id: WS-008
name: unified-node-graph-icon
zhName: 节点拓扑品牌图标统一
status: active
priority: P2
domains:
  - dev-worker-mesh
requirements:
  - specs/dev-worker-mesh/requirements/REQ-20261224-010-icon-unify-node-graph.md
related: []
blockedBy: []
nextAction: 在可操作 DSH 桌面窗口时补查插件行、详情页、全局侧边栏与设置弹窗分区新图标；已完成主图标 30/36px 与任务中心新资源真实渲染，待确认真实显示后把 REQ-20261224-010 与 WS-008 更新为 verified / accepted
resumeCondition: 可在当前 DSH 环境重载 dsh-dev-worker-mesh 插件并观察插件行/详情图标时恢复真实显示验收
updatedAt: 2026-12-24
---

# 节点拓扑品牌图标统一（unified-node-graph-icon）

## 目标与范围

把用户定稿的节点拓扑图标（5 个不等大节点、6 条粗圆头直连边，参考图为黑色稿）统一到四个图标位：根目录 `icon.svg`（DSH 插件生产图标）、`client.js` `DevWorkerMeshIcon`（全局侧边栏入口与 `settings.section.icon` 设置弹窗分区入口）、任务中心网页 `brand-mark`。三处共享同一定稿拓扑、节点位置与相对大小；主图标与网页品牌标线宽 1.17，侧边栏 16px 导航格内线宽补偿为 1.8；主图标与网页品牌标用单色 `#0d9488`，侧边栏跟随 `currentColor`。

不包含：参考图入库、背景瓦片/详情页特性图、任务中心其余 UI 改动。

## 当前状态

- 参考图实测：5 节点中心与半径、6 条边连接关系、线宽均已测量并按轮廓等比归一化到 36×36 viewBox（水平边距 3、垂直居中）。
- 四处图标位已替换为同一几何（含 `settings.section.icon` 覆盖默认齿轮）；渐变瓦片与伪元素自绘标记已移除；侧边栏加 1.8 线宽做 16px 光学补偿。
- 红灯测试 `test/icon-brand.test.mjs` 先行确认失败，实现后 5/5 通过；清理后台残留后重新复跑全套校验。
- 已用 Chrome 真实渲染检查主图标 30/36px 的深/浅底，并在独立启动的真实任务中心实例验证新品牌标。
- 当前运行中的 DSH 任务中心重载后仍返回旧缓存；用户反馈设置弹窗分区仍显示默认齿轮，已补 `settings.section.icon` 注册与测试，覆盖设置弹窗中该分区入口。插件行/详情页/侧边栏与设置入口的真实 DSH 窗口未观测到（CUA 不可用）；真实显示验收待补。

## 交接记录

- 2026-12-24：立项并完成实现与自动化测试；新增 REQ-20261224-010（light）。几何常量在 `client.js` 以 `DWM_ICON_NODES`/`DWM_ICON_EDGES` 形式共享，测试跨文件断言一致性防止漂移。未触碰并行任务内容（index.js、lib/dsh-work-runner.mjs、dwm-workspace*、README.md、docs/DETAIL.md、WS-007 相关）；索引仅合并 WS-008 / REQ-010 的条目。
- 2026-12-24 复核：补充侧边栏 1.8 线宽补偿与对应测试；真实渲染主图标 30/36px、深浅底通过；独立任务中心实例验证新品牌标。当前 DSH 进程重载后仍返回旧的服务端页面资源，插件行/详情页/侧边栏目视验收需在 DSH 重启后补做。
