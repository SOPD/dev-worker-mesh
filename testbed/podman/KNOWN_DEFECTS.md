# 已知产品缺陷（测试工程发现）

> **历史记录说明（2026-12-29）**：本文件记录 2026-12-25 测试工程发现并修复的缺陷，属于历史快照；其中的代码位置、快照与协议语境不代表当前节点协议 v5 下的验证结果。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准。

本文件记录由 Podman 多节点测试工程发现的产品缺陷。DWM-DEF-001 已于 2026-12-25 修复（见下方「修复」节）；缺陷记录与发现时的失败用例原样保留，不改为跳过或预期失败。

## DWM-DEF-001 HTTP Range 后缀范围被解析成前缀范围

- 状态：已修复（2026-12-25 修改产品代码并回归通过）。
- 发现日期：2026-12-25。
- 发现用例：`FILE-002 文件边界负载与 Range 下载`。
- 严重级别建议：S2（文件下载边界语义错误，返回内容与请求的字节范围不一致）。
- 影响面：复用 `lib/node-http.mjs` 的 `sendStoredFile` 的所有文件 GET/HEAD 下载路径，包括人工任务文件路由与节点协议文件路由。
- 环境证据：Node v24.18.0；产品源码快照聚合指纹 `bae876415980fcd5ed030f079f50e24a178af7af77c72d130e89549dfe2e9056`。

### 现象与复现

Podman 全量用例对 1 MiB 输出文件请求 `Range: bytes=-50`，响应为 `206` 但返回 51 字节。
该用例期望返回最后 50 字节；其余 15 项检查（包括普通前缀 Range、非法/越界 Range、HEAD）通过。

在主机用当前 `sendStoredFile` 做函数级独立复现（1,048,576 字节文件）得到：

```text
Range: bytes=0-99             -> 206, content-range: bytes 0-99/1048576, 100 bytes
Range: bytes=-50              -> 206, content-range: bytes 0-50/1048576, 51 bytes
Range: bytes=-51              -> 206, content-range: bytes 0-51/1048576, 52 bytes
Range: bytes=1048526-1048575 -> 206, content-range: bytes 1048526-1048575/1048576, 50 bytes
```

按 HTTP Range 后缀语义，`bytes=-50` 应返回 `content-range: bytes 1048526-1048575/1048576`、`content-length: 50`。

### 根因定位（B 级，代码事实）

`lib/node-http.mjs:53-56` 的顺序是：

```js
if (match[1]) start = Number(match[1])
if (match[2]) end = Number(match[2])
else if (match[1]) end = info.size - 1
else if (match[2]) { start = Math.max(0, info.size - Number(match[2])); end = info.size - 1 }
```

`bytes=-50` 同时命中 `match[2]`，于是 `end` 先被设成 50，后面的后缀范围分支永远不会执行，最终变成从 0 到 50 的 51 字节前缀范围。

### 修复（已应用，2026-12-25）

- 修复位置：`lib/node-http.mjs` 的 `sendStoredFile` Range 解析分支。
- 修复逻辑：将 Range 解析改为互斥三分支——起止均存在取闭区间 `start-end`；仅有起始取起始到文件末尾；仅有后缀取末尾 N 字节（`start = max(0, size - N)`）；两者均缺失（`bytes=-`）显式返回 416。后缀分支不再被 `end = Number(match[2])` 抢占，`bytes=-N` 因此正确返回末尾 N 字节；越界、非法与空区间仍按现有校验返回 416，`bytes=N-`、显式起止等原有行为不回归。
- 回归测试：`test/node-http-range.test.mjs`（9 例，覆盖 `bytes=-50` 的内容/content-range/content-length、`bytes=-N` 大于文件长度、`bytes=-0`、`bytes=-`、`bytes=50-`、`bytes=0-99`、越界、非法 Range、无 Range）。
- 实跑证据：`npm test` 147/147 通过；修复后 `FILE-002` 单例复跑 19/19 通过（runId `r20261225T023134-9f77`），full 15/15 通过（runId `r20261225T023259-e86a`）；源指纹由 `bae87641...` 变为 `0799f451...` 并触发镜像重建。详见 [RESULTS.md](RESULTS.md)。

### 相关证据文件

- `testbed/podman/RESULTS.md`：独立全量验收的逐例结果与失败输出。
- `testbed/podman/cases/file-002.mjs`：Range 后缀的期望与断言。
- 2026-12-25 全量报告（仓库外临时目录）：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\acceptance-full-1798164396607\report.json`。
- `test/node-http-range.test.mjs`：修复后新增的产品回归测试（9 例）。
- 修复后复跑报告（仓库外临时目录）：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-file002-1798165892994\report.json`（FILE-002 单例）、`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-full-1798165978433\report.json`（full）。
