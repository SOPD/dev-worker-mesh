# testbed/podman 架构说明（ARCHITECTURE）

> **历史快照说明（2026-12-29）**：本文档描述的是旧协议/旧路由实现，尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；本文中的测试结果不得视为当前协议下的验证结果。

> 状态：设计与实现对应；实跑结论见 [RESULTS.md](RESULTS.md)（2026-12-25：DWM-DEF-001 修复后 full 15/15；修复前 14/15 作为历史保留）。
> 下文保留设计期措辞的地方以最终代码与实跑结果为准；未实跑的部分不构成已通过声明。
> 引用行号基于 2026-12-25 工作区快照（HEAD fe5ad61，存在未提交改动），行号可能随后续提交漂移，以文件内容为准。

## 1. 目的与边界

### 1.1 目的

在单机 Windows + Podman 环境内，用容器模拟多个 dev-worker-mesh 节点，对当前 `lib/` 的真实
`NodeService` 与 `NodeRequestRouter` 做协议级端到端验证：节点关联、多跳邀请、唯一授予、直连回源、
文件回传、鉴权分离、故障注入与重启持久化。被测对象是仓库现有节点协议实现，不是重新实现的替身。

### 1.2 在测试体系中的位置

- 既有单测/集成测（`npm test`，`node --test test/*.test.mjs`，package.json:39）在单进程内用内存凭据库和
  回环 HTTP 模拟多节点（test/node-network.test.mjs:22-63、test/work-routing.test.mjs:23-59），快但不经过真实网络栈。
- 本测试工程新增系统级 E2E：真实容器、真实 Podman bridge 网络、真实 DNS 解析、真实 TCP/HTTP、真实磁盘卷。
- 两层互补：单测保证逻辑分支覆盖，E2E 证明协议在容器化多节点环境下整体成立。二者不互相替代。

### 1.3 明确边界（不测什么）

- 不含真实模型调用与完整 DSH Agent：work 自动路由用例只注入 stub workRunner（lib/node-service.mjs:280-288、465-477
  的注入点；stub 用法同 test/work-routing.test.mjs:64-67），不代表真实 DSH Agent 行为。
- 不含跨物理主机部署：单机 WSL/Podman VM 内的多容器不是真多主机。
- 不含传输加密验证：节点协议本身不提供传输加密，按可信局域网/VPN 处理（AGENTS.md:3、53；SPEC.md:136、196）。
- 不含全局能力目录、自动重试、对外取消等明确不做的能力（SPEC.md:134-142）。
- 不含性能基准与容量测试。

## 2. 组件图

```mermaid
flowchart TB
  subgraph host[Windows 主机]
    CLI[run.mjs 主机 CLI / 测试驱动]
    REP[报告输出 report.json / junit.xml / summary.md / logs]
  end
  subgraph podman[Podman 专用 bridge 网络（每用例新建）]
    A[node-a 容器 :8657]
    B[node-b 容器 :8657]
    C[node-c 容器 :8657]
    D[node-d 容器 :8657 可选]
    VA[(named volume A)]
    VB[(named volume B)]
    VC[(named volume C)]
  end
  CLI -- 控制口 8658 回环动态发布 --> A
  CLI -- 负例请求 8657 回环发布 --> A
  A -- HTTP DNS alias node-b:8657 --> B
  B -- HTTP --> C
  C -- HTTP --> D
  A --- VA
  B --- VB
  C --- VC
```

ASCII 概览（以 chain3 为例）：

```text
主机驱动 ──(127.0.0.1:8658 控制口)──▶ node-a / node-b / node-c
主机驱动 ──(127.0.0.1:8657 负例口)──▶ 各节点（仅负例/探测请求）

bridge 网络内数据面（不经过主机端口映射）：
node-a ──▶ node-b ──▶ node-c      （邀请转发链）
node-c ─────────────▶ node-a      （直连回源：accept/文件/result）
```

## 3. 控制面与数据面

| 维度 | 控制面 | 数据面 |
| --- | --- | --- |
| 发起方 | 主机测试驱动（run.mjs / Lab 编排） | 节点容器之间 |
| 通道 | 回环动态发布的控制口（设计值 8658） | 专用 Podman bridge 网络内 DNS alias（node-a:8657 等） |
| 用途 | 建 lab、起停容器、注入 stub、暂停/断网、采集任务状态与日志 | 节点协议真实流量：peers/join、offers、accept、result、文件上传下载 |
| 隔离 | 每用例独立网络与容器，用例间不共享 | 同上；bridge 网络外不可达 |

要点：

- 主机还向宿主发布各节点 8657，仅用于负例请求（如未鉴权访问、错误凭据、请求体边界），不用于正向数据面编排。
- 节点间通信必须走容器内 DNS 解析（`node-a`、`node-b`…），从而真实检验 Podman 网络与 DNS 行为，
  这是与既有单进程单测的核心差异。
- 具体端口发布方式、控制口实现与清理顺序以 run.mjs 与 lib/ 最终代码为准；本文只冻结「控制面回环动态发布、
  数据面仅 bridge 内 DNS」这一结构约束。

## 4. 一个用例的生命周期

```text
1. image/fingerprint  从当前源码构建节点镜像；记录参与构建的源文件 SHA-256 与 git 状态，写入报告
2. network            新建该用例专属的 Podman bridge 网络
3. containers         按拓扑启动 3–4 个节点容器，每节点独立 named volume；应用容器加固选项
4. links              通过控制面驱动节点互联（peers/join），建立 links 声明的关联关系
5. act                执行用例动作：提交任务、注入故障、等待终态
6. assert             按用例 oracle 断言：任务状态、错误码、凭据行为、文件字节、日志证据
7. logs               采集容器日志与任务目录证据进入报告 logs/
8. cleanup            移除容器、网络、卷（--keep-lab 可保留现场）
```

任一阶段失败都保留现场与日志用于诊断；断言失败是真实缺陷信号，不得弱化 oracle 使其通过（见 TEST_STRATEGY.md 第 10 节）。

## 5. 端口、DNS、卷与网络

- 节点容器内 NodeService 以 `0.0.0.0:8657` 监听（测试 harness 显式覆盖；产品默认值是回环 127.0.0.1，
  index.js:89、lib/node-configuration.mjs:9,41）。这样同网络的其它容器才能用 `http://node-x:8657` 访问。
- 控制口 8658 为测试驱动回环动态发布的编排通道；宿主侧 8657 发布仅服务负例请求。均为测试设施，不是产品行为。
- DNS：容器以 `node-a`…`node-d` 为 alias 加入 bridge 网络，节点互联与回源地址使用 `http://node-x:8657` 形式。
- 卷：每节点一个独立 named volume 挂到 `/data`，`NodeService` 根目录是 `/data/node`（node.json、peers/、tasks/、
  remote/、seen-offers.json，目录契约见 SPEC.md:18-37），文件型测试 secretStore 是 `/data/secrets.json`；用例结束默认删除，`--keep-lab` 保留。
- 网络：每用例新建独立 bridge 网络，用例之间无共享状态；故障用例（FAULT-*）在同一网络上做暂停/断开/恢复。

## 6. 测试隔离与信任边界

- 容器加固（已实装）：Containerfile 使用非 root `USER node`；Podman run 参数含 `--read-only`、`--tmpfs /tmp`、
  `--cap-drop ALL`、`--security-opt no-new-privileges`、`--pids-limit 128`、`--memory 256m`（见 `lib/lab.mjs`）；
  节点数据只写各自 named volume。
- 镜像与源快照：节点镜像从当前源码构建；报告记录源文件 SHA-256 与 git 状态（含未提交改动标记），
  保证结果可回溯到确切代码快照。
- 信任边界：测试环境内所有节点互信为「可信局域网」假设；节点协议无传输加密（AGENTS.md:53），
  因此 bridge 网络不得跨主机暴露，测试驱动只在回环发布端口。
- 控制面例外声明：`NodeRequestRouter` 的 `canAccessHuman` 在测试中被固定为允许（lib/node-http.mjs:79、100-103；
  既有单测同样传 `async () => true`，test/work-routing.test.mjs:41）。这是为了聚焦节点协议而做的测试妥协，
  不是生产安全设计；人工入口鉴权由产品自身测试（test/node-configuration.test.mjs:47-54 等）覆盖。
- 凭据卫生：互联口令、关联凭据、offer/attempt 凭据只在容器内存与凭据存储中流转，不得进入仓库、报告、
  日志回显或文档（AGENTS.md:49、52）。报告只记录凭据「存在/校验结果」，不记录明文。

## 7. 扩展点

- 新增用例：在 cases/ 下新增用例模块，声明 priority/category/suites/requirements/purpose/preconditions/steps/expected；
  `node testbed/podman/run.mjs --catalog` 重新生成 CASE_CATALOG.md。
- 新增拓扑：`Lab.createLab` 的 nodes/links 参数声明即可。已冻结拓扑：chain3（A-B-C）、
  chain4（A-B-C-D，maxHops=3 恰好到达）、fan3（A-B、A-C）。
- 节点选项：容器环境变量/命令行参数驱动 agent.mjs 配置（stub workRunner 行为、acceptWorkflows、
  offerTtlMs/maxHops 等短 TTL 参数、日志级别）。
- 报告扩展：--report-dir 指定输出目录（默认系统临时目录，不进仓库，遵守 AGENTS.md:54）；
  产物为 report.json / junit.xml / summary.md / logs。

## 8. 关键设计决策与权衡

| 决策 | 理由 | 代价/权衡 |
| --- | --- | --- |
| 被测对象用当前 lib 真实 NodeService+NodeRequestRouter | 验证的是产品代码本身，避免测试替身漂移 | 需要容器内能实例化节点服务；DSH 依赖需以 stub/适配隔离 |
| 每用例新建网络+容器+卷 | 强隔离，杜绝跨用例状态泄漏；故障用例可安全破坏 | 启动开销；用镜像复用与 --rebuild 控制成本 |
| 数据面强制 DNS alias | 真实检验容器网络与名称解析，单测无法覆盖 | 依赖 Podman 网络行为，环境故障会表现为用例失败，需区分环境性失败 |
| work 用例注入 stub workRunner | 不依赖模型与完整 DSH，协议层可确定复现 | 不代表真实 DSH Agent；该局限必须在报告中显式声明 |
| 控制面走回环动态发布端口 | 主机可编排与注入故障，同时不污染数据面 | 控制口本身是测试设施，canAccessHuman 被放宽（见第 6 节） |
| 默认报告写系统临时目录 | 遵守仓库卫生规则，不产生仓库垃圾 | 结果需主动归档；--report-dir 可指定 |

## 9. 目录与文件索引

```text
testbed/podman/
  run.mjs              主机 CLI：--suite/--case/--list/--catalog/--report-dir/--node-image/--rebuild/--verbose/--keep-lab
  lib/                 Podman 封装、Lab 生命周期、检查与报告（具体文件名以实际出现为准）
  node/agent.mjs       容器内节点入口：实例化 NodeService/NodeRequestRouter 并监听
  node/Containerfile   节点镜像构建（从仓库源码复制 lib/ 等）
  cases/               用例模块（LINK/ROUTE/FILE/AUTH/STATE/FAULT 系列）
  README.md            操作说明（前置条件、命令、故障排查）
  CASE_CATALOG.md      由 --catalog 生成的用例目录
  RESULTS.md           实跑结果记录（由执行者在实际运行后撰写）
  KNOWN_DEFECTS.md     已确认产品缺陷的记录（DWM-DEF-001 已修复）
  ARCHITECTURE.md      本文
  TEST_STRATEGY.md     测试策略
  TRACEABILITY.md      需求追踪矩阵
  DESIGN_REVIEW.md     设计评审记录
```

## 10. 未验证事项与限制

1. 容器加固、控制口 8658 与卷挂载路径以 `node/agent.mjs`、`lib/lab.mjs` 为准，均已在实跑中通过控制面健康检查。
2. 全部用例的实跑结论见 [RESULTS.md](RESULTS.md)；FILE-002 曾归因于 [KNOWN_DEFECTS.md](KNOWN_DEFECTS.md) 的产品缺陷，修复后 full 15/15 通过。
3. 单机多容器 ≠ 多主机：时钟、网络分区、主机故障等真实分布式问题不在覆盖范围。
4. stub workRunner 不验证真实 DSH Agent 的模型调用、工作区与交付物行为（SPEC.md:260-277 已由单测部分覆盖）。
5. 无传输加密意味着本测试不检验任何机密性/完整性信道属性；AUTH 系列只验证鉴权与请求边界。
