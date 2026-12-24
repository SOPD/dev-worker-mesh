---
id: REQ-20261224-010
title: 统一插件与任务中心的节点拓扑品牌图标
domain: dev-worker-mesh
mode: light
type: feature
status: implementing
realAcceptanceRequired: true
workstream: WS-008
---

## 业务需求

用户从参考稿定稿了 dev-worker-mesh 的品牌图标：5 个不等大实心圆节点与 6 条粗圆头直连边构成的非对称节点拓扑。该定稿需要统一替换现有四个图标位，避免插件图标、全局侧边栏入口、设置弹窗分区入口与任务中心网页品牌标各自为政。

成功标准：四个图标位呈现同一定稿拓扑与节点几何；全局侧边栏与设置弹窗分区图标在 16px 下做线宽光学补偿；在 DSH 深浅主题与 30/36px 实际显示尺寸下清晰可辨；不引入背景瓦片、文字或装饰。

范围与边界：只改 `icon.svg`、`client.js` 的 `DevWorkerMeshIcon` 及其 `sidebar.panellist` / `settings.section.icon` 注册，与 `lib/web/task-center.html`、`lib/web/task-center.css` 的品牌标；不新增背景瓦片、阴影、渐变、滤镜、脚本或 `<style>`；不改动任务中心其余样式与页面行为。

约束：参考稿为黑色稿；DSH 插件图标出现在深浅两种主题，若单色黑或白无法兼顾，使用已验证的单色品牌青绿 `#0d9488`（节点与连线统一）作为主图标与网页品牌标颜色，全局侧边栏入口与设置弹窗分区图标跟随 `currentColor`。

## 领域分析

不适用：纯 UI 图标定稿与四处复用，不涉及节点协议、任务语义或跨节点行为。

## 产品需求

- PR-1：插件唯一生产图标 `icon.svg` 为定稿节点拓扑：36×36 viewBox、透明底、5 个节点与 6 条边、等比归一化并视觉居中、自包含且可解码、不超过 256 KiB、无背景瓦片/文字/装饰/禁用元素（脚本、`<style>`、滤镜、渐变等）。
- PR-2：DSH 全局侧边栏入口与设置弹窗分区入口（`client.js` 的 `DevWorkerMeshIcon` 与 `settings.section.icon` 注册）使用同一定稿拓扑与节点几何；因宿主导航格为 16px，连线以 1.8 线宽做光学补偿（主图标仍为 1.17），颜色跟随 `currentColor`，不写死色值。
- PR-3：任务中心网页品牌标（`task-center.html` 的 `brand-mark` 与 `task-center.css`）使用同一拓扑；不再使用渐变瓦片与伪元素自绘标记，颜色为品牌青绿 `#0d9488`。
- PR-4：四个图标位的几何由自动化测试防止漂移：节点数、边数、连接关系、半径与线宽比例、居中与边距、禁用元素与导出引用一致性均有断言。

## 测试项目

| TI | 来源 PR | 验证目标 | 类型 | 主测试层 |
| --- | --- | --- | --- | --- |
| TI-1 | PR-1 | icon.svg 结构、几何、颜色、尺寸与自包含约束 | 自动化 | 单元测试 |
| TI-2 | PR-2 | 全局侧边栏与设置弹窗分区图标共享几何常量、viewBox 与 currentColor | 自动化 | 单元测试 |
| TI-3 | PR-3 | 任务中心品牌标拓扑与样式约束（无渐变瓦片/伪元素） | 自动化 | 单元测试 |
| TI-4 | PR-4 | 四处图标拓扑互相一致，package.json 导出引用有效 | 自动化 | 单元测试 |

## 测试用例

| TC | 来源 TI/PR | Given / When / Then | 对应测试文件 |
| --- | --- | --- | --- |
| TC-1 | TI-1 / PR-1 | 读取 `icon.svg`；断言 36×36 viewBox、5 circle + 6 line、`#0d9488`、线宽与半径比例、居中边距，且不含 rect/style/script/image/foreignObject/gradient/filter/shadow/opacity，体积 ≤256 KiB | test/icon-brand.test.mjs |
| TC-2 | TI-2 / PR-2 | 读取 `client.js`；断言 `DWM_ICON_NODES`/`DWM_ICON_EDGES` 与定稿几何一致、viewBox `0 0 36 36`、渲染 circle 与 line、使用 currentColor 且文件不含写死色值；断言 `settings.section.icon` 以同一 id 注册 `DevWorkerMeshIcon` | test/icon-brand.test.mjs |
| TC-3 | TI-3 / PR-3 | 读取任务中心 HTML/CSS；断言 brand-mark 内联 SVG 拓扑一致、viewBox 与 currentColor、`.brand-mark` 使用 `#0d9488` 且无渐变/阴影/伪元素自绘 | test/icon-brand.test.mjs |
| TC-4 | TI-4 / PR-4 | 解析四处图标；断言节点/边集合与连接关系跨文件一致，package.json `./icon` 指向存在的 `icon.svg` 且 `files` 包含它 | test/icon-brand.test.mjs |

## 实现方案

当前模块：根目录 `icon.svg`（package.json `./icon` 导出）；`client.js` `DevWorkerMeshIcon`（`sidebar.panellist` 与 `settings.section.icon` 槽位）；`lib/web/task-center.html` + `lib/web/task-center.css` 的 `.brand-mark`。

定稿几何从参考图实测后等比归一化到 36×36 viewBox：水平边距 3、垂直居中；节点半径 2.45–2.53（底部节点略大），线宽 1.17（圆头）。侧边栏在 16px 导航格内把线宽补偿为 1.8，避免按 viewBox 缩小后过细；节点与连线坐标保持一致。坐标在 `icon.svg`、`client.js` 的 `DWM_ICON_NODES`/`DWM_ICON_EDGES`（两个图标注册复用它）与任务中心内联 SVG 中保持一致，由 `test/icon-brand.test.mjs` 防止漂移。

颜色：主图标与网页品牌标用单色 `#0d9488`（深浅主题均已验证可见）；全局侧边栏与设置弹窗分区图标用 `currentColor` 随主题。任务中心品牌标由渐变瓦片+伪元素改为 `color:#0d9488` 的内联 SVG，尺寸保持 24px 以免布局变化。

不包含：参考图本体不入库；不新增背景瓦片或详情页特性图；不改动任务中心其余 UI。

## 验证与验收

自动化：`node --test test/icon-brand.test.mjs`、`npm test`、`npm run verify:workflow`、`npm run test:workflow`。

回归项：任务中心页面加载与登录流程不受品牌标改动影响（既有 `test/web-task-center.test.mjs` 等通过）。

真实环境验收：主图标在 30px 与 36px、深色底与浅色底用真实渲染（非 mock）检查可辨识度与居中；如当前 DSH 环境可重载插件，再核对插件行与详情页图标显示；无法重载时如实记录为未验证。
