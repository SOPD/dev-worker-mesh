# Podman 多节点组网测试实跑结果（2026-12-25）

> **历史结果说明（2026-12-29）**：本文中的 full 15/15 等结果对应 2026-12-25 的旧协议快照，不适用于当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；容器测试床尚未在当前协议上实际运行，不能把本文结果视为当前验证通过。

本文记录本工程在当前工作树快照上的实际执行结果。设计与证据等级见 [DESIGN_REVIEW.md](DESIGN_REVIEW.md)，用例设计见 [CASE_CATALOG.md](CASE_CATALOG.md)，已知产品缺陷见 [KNOWN_DEFECTS.md](KNOWN_DEFECTS.md)。第 1–5 节保留 2026-12-25 修复前 full 14/15 的历史记录；第 6 节为 DWM-DEF-001 修复后的复跑证据（full 15/15）。

## 1. 被测快照与环境

- 仓库：`C:\work\dev-worker-mesh`；Git HEAD `fe5ad61c8efb3d3632743e9792c389da781ff381`，`gitDirty=true`（含开工前已有的未提交改动和本次测试工程文件，不能用本文替代 diff 审计）。
- 镜像构建源文件聚合指纹：`bae876415980fcd5ed030f079f50e24a178af7af77c72d130e89549dfe2e9056`（20 个文件，含 `lib/`、`package.json`、`testbed/podman/node/agent.mjs`、`node/Containerfile`）。
- Lab 镜像：`dwm-lab-node:bae876415980`，镜像 ID `8726db385f9b24bd2efba205cd6bd76be08424806c56083555c6ba6253d15686`（缓存复用）。
- 基础镜像：`docker.m.daocloud.io/library/node:lts-alpine`，镜像 ID `1185bc3113149ddf267acf78f69b0a12a48995d903b45a0e9926058ab5edab36`。
- Podman client/server 6.1.4；WSL2 `podman-machine-default`，rootful，netavark/aardvark-dns；主机 Windows 11，Node v24.18.0。
- 以下报告目录都在仓库外的系统临时目录；运行时默认同样写入 `%TEMP%\dwm-podman-lab\`。

## 2. 独立全量验收（主结果）

命令：

```text
node testbed/podman/run.mjs --suite full --node-image docker.m.daocloud.io/library/node:lts-alpine --report-dir C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\acceptance-full-1798164396607
```

- runId：`r20261225T020637-5d28`；开始 2026-12-25T02:06:37.797Z，结束 02:10:22.638Z；耗时 223.0 s；退出码 **1**。
- 结果：**15 例，通过 14，失败 1**（`FILE-002`，已定位为产品缺陷 DWM-DEF-001）。
- 报告：`report.json`、`junit.xml`、`summary.md`、`logs/<caseId>/*.log`。
- 密钥兜底扫描：59 处检查，`clean=true`，未改写任何内容。
- 清理与残留：15 例均完成清理，`residuals` 中容器/卷/网络全部为空；执行后在宿主机按 `label=io.dwm.lab.run` 再查也无残留。

| 用例 | 优先级 | 状态 | 耗时 | 检查 |
| --- | --- | --- | --- | --- |
| LINK-001 双节点互联建立与非法请求拒绝 | P0 | PASS | 9.6s | 9/9 |
| ROUTE-001 单跳网络 probe 成功、直达回源与动态 peer | P0 | PASS | 14.0s | 7/7 |
| ROUTE-002 四节点链 maxHops 恰好到达 | P1 | PASS | 17.9s | 5/5 |
| ROUTE-003 maxHops=1 时邀请不达远端并结构化失败 | P0 | PASS | 13.9s | 5/5 |
| ROUTE-004 fan3 两候选竞争时只执行一次 | P0 | PASS | 14.2s | 5/5 |
| ROUTE-005 远端执行失败时错误回传且不自动重试 | P1 | PASS | 13.7s | 5/5 |
| ROUTE-006 六个 probe 并发时不串任务且记录时延 | P1 | PASS | 14.1s | 13/13 |
| ROUTE-007 无本机执行器时自动转发到 stub 节点 | P0 | PASS | 14.8s | 9/9 |
| FILE-001 中文文本附件经 file-echo 正确往返 | P0 | PASS | 19.2s | 5/5 |
| FILE-002 文件边界负载与 Range 下载 | P1 | **FAIL** | 21.3s | 15/16 |
| AUTH-001 未授权节点请求被拒绝 | P0 | PASS | 9.2s | 9/9 |
| AUTH-002 请求体限制与错误 JSON 处理 | P1 | PASS | 5.3s | 6/6 |
| STATE-001 容器重启后身份、凭据与任务保留 | P0 | PASS | 14.5s | 7/7 |
| FAULT-001 执行节点暂停时结构化失败并恢复 | P1 | PASS | 20.9s | 5/5 |
| FAULT-002 中间节点断网时结构化失败并重连恢复 | P1 | PASS | 20.5s | 8/8 |

### 失败项（保留为红色门禁）

`FILE-002` 的 16 项检查中 15 项通过，失败检查是 `Range 后缀返回 206 且内容正确`，实际 `status=206 bytes=51`。
2026-12-25 用当前 `sendStoredFile` 在主机上独立复现：`Range: bytes=-50` 返回 `content-range: bytes 0-50/1048576`、51 字节，而非末尾 50 字节；根因和修复建议见 [KNOWN_DEFECTS.md](KNOWN_DEFECTS.md)。
本测试工程没有修改产品代码，也没有把该断言改成预期失败；在产品修复前，full 套件应保持 1 个失败。

### 记录的指标

`ROUTE-006`（6 个并发 probe，仅供观测、不设验收阈值）：总耗时 336 ms，提交耗时 74 ms，单任务 236–238 ms，平均值 237 ms，p95 238 ms。

## 3. 最终冒烟复跑

命令：`node testbed/podman/run.mjs --suite smoke --node-image docker.m.daocloud.io/library/node:lts-alpine --report-dir C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\acceptance-smoke-final`

- runId：`r20261225T021121-3ede`；耗时 82.2 s；退出码 **0**；**6/6 通过**。
- 用例：LINK-001、ROUTE-001、ROUTE-003、FILE-001、AUTH-001、STATE-001；密钥扫描 24 处，`clean=true`；逐例残留为空。
- 报告目录：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\acceptance-smoke-final`。

## 3.1 工程自检与健壮性检查

- 仓库既有单测 `npm test`：133 个测试全部通过（0 失败，约 17.6 s）；这是当前含其它未提交工作树改动的单测基线。
- 对 testbed 内全部 `.mjs` 执行 `node --check` 通过；新增代码无注释、无第三方依赖。
- 失败回滚实测：直接调用 `createLab` 并传入不存在的 link 节点，按预期在关联阶段抛错；随后按 runId 标签核查容器、卷、网络均为空，证明半创建资源会回滚。
- 报告和目录：full/smoke 报告均由 `report.json`、`junit.xml`、`summary.md` 与逐节点日志组成；`CASE_CATALOG.md` 由 `run.mjs --catalog` 生成，15 个用例与 12 条需求映射全覆盖。

## 4. 判读与范围

- 测试工程本身已落地并真实运行：容器化真实 NodeService + NodeRequestRouter、逐用例独立网络/卷/容器、失败回滚、清理残留判定、报告与密钥扫描、故障注入和恢复验证都经过实跑。
- 结果判读：14 个行为用例通过；1 个边界用例失败且已归因到可复现的产品缺陷。`--suite full` 因此在修复前返回 1；`--suite smoke` 返回 0。
- `ROUTE-007` 使用的是测试专用 stub workRunner，只证明自动路由与产物回传协议闭环，不是完整 DSH Agent/模型执行验证。
- 本工程是单机 WSL2 内的多容器协议级 E2E；不覆盖真实多主机、传输加密、真实丢包/时钟漂移、长期稳定性或性能容量验收。

## 5. 复现与结论稳定化

- 在同源快照上可用 `--rebuild` 排除镜像缓存影响；不同宿主或升级 Podman/基础镜像后应重新运行并记录新的 runId。
- 若产品修复 DWM-DEF-001，应先重跑 `--case FILE-002`，再跑 full；只有新的实跑报告才能替换本结果，不得直接改写历史结果。

## 6. DWM-DEF-001 修复后复跑（2026-12-25）

产品缺陷 [DWM-DEF-001](KNOWN_DEFECTS.md)（HTTP Range 后缀被解析成前缀）已修复：`lib/node-http.mjs` 的 `sendStoredFile` Range 解析改为互斥三分支，并新增产品回归测试 `test/node-http-range.test.mjs`（9 例）。本节记录修复后的复跑证据；上文第 1–5 节保留修复前 14/15 的历史记录，未改写。

### 6.1 单元测试基线

- `npm test`：147 个测试全部通过（0 失败，约 18.5s），其中含新增 `test/node-http-range.test.mjs` 的 9 个 Range 回归用例。

### 6.2 FILE-002 单例复跑

命令：

```text
node testbed/podman/run.mjs --case FILE-002 --node-image docker.m.daocloud.io/library/node:lts-alpine --report-dir C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-file002-1798165892994
```

- runId：`r20261225T023134-9f77`；开始 2026-12-25T02:31:34.689Z，结束 02:32:04.699Z；用例耗时 23.4s；退出码 **0**。
- 结果：**1 例，通过 1**，FILE-002 检查 **19/19** 通过；此前失败的检查 `Range 后缀返回 206 且内容正确` 现为 `status=206 bytes=50`。
- 源指纹：`0799f451b5499e577196dba679281b00a5b49e8c2b4928ba30e08f5c0dae3387`（20 个文件），较修复前 `bae87641...` 变化并触发镜像重建（`imageCached=false`，构建 4987ms）。
- 镜像：`dwm-lab-node:0799f451b549`，镜像 ID `776a6f434d37b1aac0b6df20d12f2e967ea2005ecbd313d5ad3a4c62725508ca`；基础镜像 ID `1185bc3113149ddf267acf78f69b0a12a48995d903b45a0e9926058ab5edab36`。
- 密钥兜底扫描：6 处检查，`clean=true`。清理与残留：容器/卷/网络均已移除，`residuals` 为空。
- 报告目录：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-file002-1798165892994`。

### 6.3 独立全量复跑（主结果）

命令：

```text
node testbed/podman/run.mjs --suite full --node-image docker.m.daocloud.io/library/node:lts-alpine --report-dir C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-full-1798165978433
```

- runId：`r20261225T023259-e86a`；开始 2026-12-25T02:32:59.632Z，结束 02:36:56.163Z；总耗时 234.9s；退出码 **0**。
- 结果：**15 例，通过 15，失败 0**。
- 源指纹：`0799f451b5499e577196dba679281b00a5b49e8c2b4928ba30e08f5c0dae3387`（与 6.2 相同）；镜像 `dwm-lab-node:0799f451b549`（缓存复用，`imageCached=true`，构建 0ms），镜像 ID `776a6f434d37b1aac0b6df20d12f2e967ea2005ecbd313d5ad3a4c62725508ca`。
- 密钥兜底扫描：59 处检查，`clean=true`，未改写任何内容。清理与残留：15 例均完成清理，`residuals` 中容器/卷/网络全部为空。
- 报告目录：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\def001-full-1798165978433`。

| 用例 | 优先级 | 状态 | 耗时 | 检查 |
| --- | --- | --- | --- | --- |
| LINK-001 双节点互联建立与非法请求拒绝 | P0 | PASS | 9.6s | 9/9 |
| ROUTE-001 单跳网络 probe 成功、直达回源与动态 peer | P0 | PASS | 14.3s | 7/7 |
| ROUTE-002 四节点链 maxHops 恰好到达 | P1 | PASS | 18.9s | 5/5 |
| ROUTE-003 maxHops=1 时邀请不达远端并结构化失败 | P0 | PASS | 14.9s | 5/5 |
| ROUTE-004 fan3 两候选竞争时只执行一次 | P0 | PASS | 14.6s | 5/5 |
| ROUTE-005 远端执行失败时错误回传且不自动重试 | P1 | PASS | 14.7s | 5/5 |
| ROUTE-006 六个 probe 并发时不串任务且记录时延 | P1 | PASS | 14.3s | 13/13 |
| ROUTE-007 无本机执行器时自动转发到 stub 节点 | P0 | PASS | 14.5s | 9/9 |
| FILE-001 中文文本附件经 file-echo 正确往返 | P0 | PASS | 20.2s | 5/5 |
| FILE-002 文件边界负载与 Range 下载 | P1 | PASS | 21.9s | 19/19 |
| AUTH-001 未授权节点请求被拒绝 | P0 | PASS | 10.0s | 9/9 |
| AUTH-002 请求体限制与错误 JSON 处理 | P1 | PASS | 6.0s | 6/6 |
| STATE-001 容器重启后身份、凭据与任务保留 | P0 | PASS | 16.5s | 7/7 |
| FAULT-001 执行节点暂停时结构化失败并恢复 | P1 | PASS | 22.2s | 5/5 |
| FAULT-002 中间节点断网时结构化失败并重连恢复 | P1 | PASS | 22.3s | 8/8 |

### 6.4 记录的指标

`ROUTE-006`（6 个并发 probe，仅供观测、不设验收阈值）：总耗时 334 ms，提交耗时 78 ms，单任务 232 ms，平均值 232 ms，p95 232 ms。

### 6.5 结论

- DWM-DEF-001 修复后 full 套件 **15/15 通过、退出码 0**；FILE-002 的 Range 后缀断言以真实容器响应通过。
- 本次复跑未改动任何用例断言或 oracle；修复前 14/15 的失败记录保留在第 1–5 节作为红色门禁历史。
- 报告目录均在仓库外系统临时目录；执行后在宿主机按 `label=io.dwm.lab.run` 复查无容器/卷/网络残留。

### 6.6 根代理独立验收复跑

- 独立执行 `npm test`：**147/147 通过**（18.1s）。
- 独立执行 full（相同基础镜像与源指纹）：runId `r20261225T025301-3029`，开始 2026-12-25T02:53:01.779Z，结束 02:56:45.752Z，**15/15 通过、退出码 0**，耗时 222.3s；FILE-002 为 19/19，全部用例 `residuals` 为空。
- 报告目录：`C:\Users\zx\AppData\Local\Temp\dwm-podman-lab\verify-full-after-def001`（`secretScan.clean=true`，检查 59 处；镜像 `dwm-lab-node:0799f451b549`，镜像 ID `776a6f434d37b1aac0b6df20d12f2e967ea2005ecbd313d5ad3a4c62725508ca`）。
- 额外 HTTP Range 边界探针：空文件无 Range、空文件后缀、后缀长度大于文件、`bytes=0-0`、`bytes=0-`、`bytes=-0`、`bytes=-`、后缀 HEAD 全部符合预期。执行后按 `label=io.dwm.lab.run` 再查容器/卷/网络均为空。
