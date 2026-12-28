# Podman 本地多节点组网测试工程（testbed/podman）

> **历史快照说明（2026-12-29）**：本文档及同目录多数记录描述的是旧协议/旧路由实现（如 `routeHistory`、`maxHops`、`offerTtlMs`、`acceptDecisionMs` 等），尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准。本文中的测试结果只代表当时快照，不得视为当前协议下的验证结果；容器测试床尚未在当前协议上实际运行。

本工程在本地 Podman 环境中，用真实容器节点运行 dev-worker-mesh 当前工作树的产品代码
（lib/node-service.mjs 的 NodeService 与 lib/node-http.mjs 的 NodeRequestRouter），
自动化验证多节点组网、任务路由、文件回传、鉴权、状态持久化与故障恢复。

## 当前验收快照（2026-12-25，DWM-DEF-001 修复后）

- 独立 full：15 例全部通过，退出码 0。此前 FILE-002 捕获的产品缺陷
  [DWM-DEF-001](KNOWN_DEFECTS.md)（HTTP Range 后缀解析）已修复；修复后 FILE-002 与 full 的复跑
  命令、源指纹、runId、逐例结果与清理/密钥扫描证据见 [RESULTS.md](RESULTS.md)。
- smoke：6/6 通过。命令、源指纹、耗时、逐例结果与清理/密钥扫描证据见 [RESULTS.md](RESULTS.md)。
- 修复前的 full 14/15（FILE-002 失败）作为历史门禁记录保留在 RESULTS.md，未改写；本次只追加修复后
  复跑结果，没有改动任何用例断言或 oracle。

## 环境要求

- Windows 11 / Linux / macOS，Node.js ≥ 24（仅用内置能力，无第三方依赖）。
- Podman ≥ 4 且 machine 正在运行（本工程在 Podman 6.1.4 + WSL2 上验收）。
- 一个可解析的 Node 基础镜像：默认 node:lts-alpine，可用 --node-image 或环境变量
  DWM_LAB_NODE_IMAGE 覆盖（例如本地全名 docker.m.daocloud.io/library/node:lts-alpine）。

## 用法

```bash
node testbed/podman/run.mjs                          # 默认 full 套件（15 例）
node testbed/podman/run.mjs --suite smoke              # 冒烟 6 例
node testbed/podman/run.mjs --suite regression         # 回归 10 例
node testbed/podman/run.mjs --case LINK-001            # 单例
node testbed/podman/run.mjs --case ROUTE-001,ROUTE-004 # 多例（也可重复 --case）
node testbed/podman/run.mjs --list                     # 列出全部用例
node testbed/podman/run.mjs --catalog                  # 输出用例目录 Markdown 到 stdout
node testbed/podman/run.mjs --node-image docker.m.daocloud.io/library/node:lts-alpine
node testbed/podman/run.mjs --rebuild                 # 忽略镜像缓存强制重建
node testbed/podman/run.mjs --verbose                 # 输出 podman 命令与 Lab 细节
node testbed/podman/run.mjs --keep-lab                # 结束后保留容器/卷/网络以便排查
node testbed/podman/run.mjs --report-dir <dir>        # 指定报告目录
```

退出码：0 全部通过；1 有用例失败；2 基础设施失败（podman 不可用、镜像构建失败、参数错误等）。

或运行 npm run test:podman（等价于不带参数的 full 套件）。

## 运行模型

- 每个用例创建全新 Podman bridge 网络（自定义 DNS 别名 node-<alias>）与 2–4 个节点容器，
  容器名/网络名/卷名均带 dwm-<runId>-<caseId> 前缀，并打标签 io.dwm.lab.run/case/node。
- 容器以非 root node 用户运行，使用 --read-only --tmpfs /tmp --cap-drop=ALL
  --security-opt no-new-privileges --pids-limit=128 --memory=256m；不使用 privileged 或 host 网络。
- 每节点一个 named volume 挂载到 /data，保存节点配置、互联口令、关联凭据与任务记录，重启后保留。
- 节点间通信只走网络内部地址 http://node-<alias>:8657（真实 DNS）；宿主机仅通过
  127.0.0.1 动态发布端口访问每节点的协议端口（8657）与测试控制面（8658），不占用固定宿主机端口。
- 镜像从当前工作树暂存构建（package.json、lib/、node/agent.mjs、node/Containerfile），
  以源文件 SHA-256 聚合指纹打本地 tag 并缓存；--rebuild 强制重建。构建上下文暂存在
  os.tmpdir()/dwm-podman-<runId>/context，不会把仓库内 .tmp-* 或 node_modules 带入镜像。
- 报告默认写入 os.tmpdir()/dwm-podman-lab/<runId>/，含 report.json、junit.xml、summary.md、
  logs/<caseId>/（每节点容器日志与驱动日志）。报告写出前做密钥扫描与兜底脱敏。

## 用例套件

| 套件 | 数量 | 用例 |
| --- | --- | --- |
| smoke | 6 | LINK-001、ROUTE-001、ROUTE-003、FILE-001、AUTH-001、STATE-001 |
| regression | 10 | smoke 6 例 + ROUTE-002、ROUTE-004、ROUTE-005、ROUTE-007 |
| full | 15 | regression + ROUTE-006、FILE-002、AUTH-002、FAULT-001、FAULT-002 |

--catalog 输出含目的、前置条件、步骤、预期与需求映射（REQ-LINK-01、REQ-ROUTE-01..04、
REQ-FILE-01、REQ-WORK-01、REQ-AUTH-01..02、REQ-STATE-01、REQ-FAULT-01..02）的完整 Markdown 目录。

## 重要警告与已知限制

- 控制面 8658 是测试专用接口：canAccessHuman 固定允许、/lab/identity 会返回互联口令，
  仅供本测试工程在本地回环地址使用，绝不能暴露到任何非受信网络，也不是产品能力。
- stub workRunner：ROUTE-007 使用 LAB_STUB_WORK_RUNNER=1 启用的桩执行器，只验证通用 work
  的自动路由与产物回传链路；它不是 DSH Agent，不代表真实通用任务执行质量。
- FAULT-001 用暂停容器模拟节点不可用（cgroup freezer），不等同于网络包级丢包。
- FAULT-002 的 Podman 行为：podman network disconnect 会同时失效 DNS 别名与宿主机端口转发；
  恢复接入后若控制端口不可达，用例会自动 podman restart 节点容器以重建端口发布，并在
  driver.log 中记录。这是 Podman 6.1.4（WSL2）下的实测适配，不代表产品行为。
- 镜像以指纹 tag 缓存（dwm-lab-node:<指纹前12位>）；产品源码变更后指纹变化会自动重建。
- 节点协议本身不提供传输加密（与产品一致），本工程仅在单机 Podman 网络内使用。
- 用例结束（含失败）一律清理容器/卷/网络；清理后按标签核查 io.dwm.lab 残留并写入报告。
- 产品缺陷 DWM-DEF-001（`Range: bytes=-N` 曾被解析成前缀范围，返回 `N+1` 字节）已修复；
  修复位置、逻辑摘要、回归测试与实跑证据见 [KNOWN_DEFECTS.md](KNOWN_DEFECTS.md)，
  修复后 FILE-002 与 full 复跑通过，证据见 [RESULTS.md](RESULTS.md)。

## 目录结构

```text
testbed/podman/
  run.mjs                 主 CLI
  README.md               本文档
  ARCHITECTURE.md         架构与扩展点
  TEST_STRATEGY.md        测试策略与入口/退出准则
  TRACEABILITY.md         需求 → 用例 → 证据追踪
  DESIGN_REVIEW.md        调研、质疑与设计决策记录
  CASE_CATALOG.md         由 --catalog 从用例元数据生成的用例目录
  RESULTS.md              独立实跑的结果记录
  KNOWN_DEFECTS.md        已确认产品缺陷的记录（DWM-DEF-001 已修复）
  node/Containerfile      节点镜像定义（ARG NODE_IMAGE）
  node/agent.mjs          容器内节点：产品 NodeService + Router + 测试控制面 + stub runner
  lib/podman.mjs          Podman CLI 封装
  lib/image.mjs           构建上下文暂存与镜像构建/缓存
  lib/fingerprint.mjs     源文件指纹与 git 状态
  lib/lab.mjs             Lab 编排：网络/卷/容器、节点句柄、任务与故障注入 API
  lib/assert.mjs          检查收集器
  lib/redact.mjs          密钥脱敏
  lib/report.mjs          report.json / junit.xml / summary.md 与密钥扫描
  lib/cases.mjs           用例选择、列表与目录格式化
  cases/*.mjs             15 个用例
```
