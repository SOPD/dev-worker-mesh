# testbed/podman 测试策略（TEST_STRATEGY）

> **历史快照说明（2026-12-29）**：本文档中的拓扑、参数和行号对应旧协议/旧路由实现，尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；本文中的执行结果不得视为当前协议下的验证结果。

> 状态：策略与准则文档。执行状态见 [RESULTS.md](RESULTS.md)（2026-12-25：DWM-DEF-001 修复后 full 15/15；修复前 14/15 作为历史保留）；
> 本文引用行号基于 2026-12-25 工作区快照（HEAD fe5ad61，含未提交改动）。

## 1. 定位与参考

本策略参考 ISO/IEC/IEEE 29119 系列（测试文档组织：策略、用例规格、入口/退出准则、可追溯性）与
ISO/IEC 25010（质量特性分类）的概念框架编写，仅借用其结构，不宣称任何认证或合规符合性。
仓库既有约束优先：诚实原则（AGENTS.md:45，不得把未运行的验证写成通过）、仓库卫生（AGENTS.md:54）、
凭据边界（AGENTS.md:49、52）。

## 2. 范围

### 2.1 在范围内

- 对象：当前 `lib/node-service.mjs`（NodeService）与 `lib/node-http.mjs`（NodeRequestRouter）的真实代码，
  在容器化多节点环境下经真实 HTTP 验证。
- 行为域：节点关联（LINK）、任务路由与授予（ROUTE）、文件传输（FILE）、鉴权与请求边界（AUTH）、
  重启持久化（STATE）、故障注入与恢复（FAULT）。
- 内置工作流 probe / file-echo / fail 作为协议验证载体（lib/node-service.mjs:278-290、450-479）；
  work 自动路由用 stub workRunner 驱动（注入点 lib/node-service.mjs:280-288、465-477）。
- 拓扑：chain3（A-B-C）、chain4（A-B-C-D，maxHops=3 恰好到达）、fan3（A-B、A-C）；
  新拓扑经 `Lab.createLab` nodes/links 声明扩展。

### 2.2 不在范围内

- 真实模型调用、完整 DSH Agent 执行、DSH 面板/网页行为（由既有单测与人工验收覆盖）；
- 跨物理主机、真实网络分区、时钟漂移环境；
- 传输加密与信道安全（产品明确不做，SPEC.md:136）；
- 性能、容量、长稳基准；
- 全局能力目录、自动重试、对外取消等明确不做的能力（SPEC.md:134-142）。

## 3. 质量特性与风险映射（ISO/IEC 25010 概念借用）

| 质量特性 | 本工程关注点 | 主要风险 | 对应用例族 |
| --- | --- | --- | --- |
| 功能适用性 | 协议语义正确：关联、多跳、唯一授予、回源、文件闭环 | 多跳/并发路径分支多，单进程单测难覆盖真实网络时序 | LINK/ROUTE/FILE |
| 可靠性（容错） | 故障下结构化失败与恢复：过期、断网、暂停、超时 | 定时器与竞态（到期授予、排队候选）易现时序缺陷 | FAULT/ROUTE |
| 安全性 | 鉴权分离、凭据生命周期、请求体/文件边界、不泄密 | 凭据处理错误会静默泄露；错误放宽会使安全回归失效 | AUTH |
| 可维护性 | 用例元数据完整、目录可生成、报告可机读 | 用例漂移导致目录与代码不一致 | 工程自身（--catalog/--list） |
| 端口性/兼容性 | Windows + Podman（WSL）环境可复现 | 环境差异导致误报 | 环境准则（第 7 节） |

## 4. 测试级别与互补关系

| 级别 | 载体 | 速度 | 覆盖差异 |
| --- | --- | --- | --- |
| 单元测试（既有） | `npm test`：test/*.test.mjs，进程内 NodeService + 回环 HTTP + 内存凭据库 | 秒级 | 逻辑分支、错误码、凭据校验矩阵（如 test/node-network.test.mjs 全部 14 例、test/work-routing.test.mjs 6 例） |
| 系统 E2E（本工程新增） | Podman 容器 + bridge 网络 + DNS + 真实卷 + 真实 TCP | 分钟级 | 容器化部署形态、DNS 解析、跨容器 HTTP、故障注入（暂停/断网）、重启持久化的真实磁盘形态 |

互补原则：单测已验证的分支不在 E2E 重复堆叠；E2E 只验证「跨容器才可能成立」的性质与关键端到端路径。
同一行为两层都覆盖时，以单测为快速回归、E2E 为部署级验收。

## 5. 测试设计技术

- 等价类与边界值：maxHops 边界（0/1/maxHops 恰好到达/超出，lib/node-service.mjs:373-375 的 HOP_LIMIT 分支；
  钳制范围 0–16，node-service.mjs:132）；offerTtlMs 下限 50ms（node-service.mjs:133）；
  请求体 1MiB 上限（node-http.mjs:5、21-30）；Range 边界（416/206/尾字节，node-http.mjs:40-76）；
  文件超限 FILE_TOO_LARGE 与哈希不符 FILE_HASH_MISMATCH（node-service.mjs:613、619）。
- 状态转换：任务状态机 queued→dispatching→running→succeeded/failed（SPEC.md:73-77）与网络尝试状态
  offered→granted→result_received→done/failed（SPEC.md:81-84）；凭据生命周期 offer→attempt→终态失效
  （node-service.mjs:680-691）。
- 场景法：chain3 多跳探针直连回源；fan3 并发接受唯一授予；file-echo 输入下载+输出回传闭环。
- 故障注入：容器暂停（不可用 + 短 TTL 失败 + 恢复）、bridge 网络断开/恢复、过期 offer 投递、
  无候选（NO_CANDIDATE_CONNECTED，node-service.mjs:355）。
- 并发：多候选同时 accept 的唯一授予与 ALREADY_GRANTED 409（node-service.mjs:492、523-541；
  既有对照 test/node-network.test.mjs:134-152、281-298）；到期竞态授予（同测试:312-326）。
- 负例/安全：未鉴权 401、错误凭据、过期/终态 403、人工口令不能调节点协议（路由分离，node-http.mjs:100-103、128-177）、
  安全头（node-http.mjs:8-15）、凭据明文不进入任务视图/日志（node-service.mjs:207-214 删除 tokenHash 字段）。

## 6. Oracle 与证据分级

Oracle 来源优先级：① 用例声明的 expected（cases/ 源文件，权威）；② SPEC.md 可验收结果条款；
③ 现有单测断言（作为行为对照，不作为 E2E oracle 的替代）。

证据分级：

- A 级（仓库内可核验）：代码行号、SPEC 条款、既有测试断言。本文与 TRACEABILITY.md 的引用均属 A 级。
- B 级（设计推断）：由 A 级事实推理的实现预期，未经运行证实。
- C 级（待执行验证）：必须实跑才能成立的结论，一律标注「待执行验证，见 RESULTS.md」。

每用例证据包：report.json 中的断言结果、junit.xml、summary.md、容器日志 logs/、任务目录快照（--keep-lab 时）、
镜像源文件 SHA-256 清单与 git 状态。凭据明文一律不进入证据包。

## 7. 环境与数据

- 主机：Windows + Podman（WSL 后端）；启动前 Podman 不可用/镜像构建失败以基础设施失败（退出码 2）结束，
  不伪装成产品缺陷；镜像构建完成后用例运行中的异常目前计入 failed，需要按日志人工区分环境性与产品性失败。
- 数据：任务标题/描述用中性测试文本；文件用例生成可校验字节（已知 SHA-256）；不使用真实凭据、口令或仓库数据。
- 时间参数：E2E 使用短 TTL（offerTtlMs/taskDeadlineMs 按用例需要下调；产品钳制下限见 node-service.mjs:133-134），
  以压缩到期类用例时长，同时不越过产品允许的最小值。
- 报告默认写系统临时目录；--report-dir 可改；仓库内不落运行数据（AGENTS.md:54）。

## 8. 入口与退出准则

入口（开始执行前必须全部满足）：

1. `npm test` 全绿（既有单测是本工程的回归基线）；
2. Podman 环境自检通过；
3. 节点镜像可从当前源码构建，源文件指纹与 git 状态已记录；
4. 用例目录（--list）与 CASE_CATALOG.md 一致。

退出（一轮执行视为完成）：

1. 所有计划用例有明确结局：passed / failed / 环境性失败（附原因），无未执行未说明项；
2. 失败项均有日志与现场（或 --keep-lab 现场）可供复判；
3. RESULTS.md 记录：代码快照（SHA-256 + git 状态）、执行命令、逐例结论、失败分析；
4. 不存在「弱化 oracle 使其通过」的改动；如有代码修改，重跑受影响用例并在 RESULTS.md 说明。

## 9. 执行流程

```text
node testbed/podman/run.mjs --list          # 查看用例与套件
node testbed/podman/run.mjs --suite smoke   # 冒烟：最小链路可用性
node testbed/podman/run.mjs --case ROUTE-001 --verbose   # 单例调试（保留现场用 --keep-lab）
node testbed/podman/run.mjs --suite full    # 全量回归（含故障注入）
node testbed/podman/run.mjs --catalog       # 重新生成 CASE_CATALOG.md
```

失败处理：单例失败默认不中断整批；启动前基础设施失败以退出码 2 结束。当前实现没有自动的“环境性失败”分类，
运行中出现的环境异常会记为失败并保留日志，由人工按测试策略判读。

## 10. 缺陷分级与处理

- S1 阻断：协议语义错误（错误授予、凭据跨任务/跨节点可用、数据串任务）——立即修复并全量回归。
- S2 严重：结构化失败码错误、故障下不可恢复、文件字节/哈希不一致。
- S3 一般：边界处理瑕疵、日志证据缺失、报告字段错误。
- S4 提示：文案、目录元数据问题。

处理纪律：真实失败保留原始日志与断言输出，不修改 oracle、不跳过断言、不把失败改写成通过（AGENTS.md:45）；
环境性失败与产品失败分开归类；疑似产品缺陷附最小复现命令（--case + --keep-lab）。

## 11. 覆盖度量与追踪

- 需求覆盖：每条 REQ-* 至少映射一个用例（见 TRACEABILITY.md）；无映射的需求显式记为空白。
- 代码覆盖：以既有单测覆盖为基线；E2E 不单独追求行覆盖率，但要求覆盖 node-service.mjs 中
  handleOffer/handleAccept/expireAttempt/handleResult/checkOfferCredential/checkAttemptCredential/
  saveFileStream/sendStoredFile(Range) 等协议关键路径的跨容器形态。
- 用例元数据完整性：priority/category/suites/requirements 缺失即 --catalog 报警，视为工程缺陷。

## 12. 回归与冒烟套件

- smoke：6 例核心链路（关联、单跳路由、超跳失败、文件回显、鉴权、重启持久化），用于镜像构建后快速放行；
  具体入选用例以 CASE_CATALOG.md 的 suites 字段为权威。
- regression：10 例，smoke 加四节点链、唯一授予、失败不重传、work 自动路由；适合 PR/日常回归。
- full：15 例，在 regression 之外增加并发、文件边界与 FAULT 故障注入，发布前或 lib 变更后运行。
- 触发规则：lib/node-service.mjs、lib/node-http.mjs 或协议相关代码变更 → 至少 regression；
  Podman/容器基础变更 → full。

## 13. 可复现性与源快照

- 镜像从当前源码构建；报告记录参与构建源文件的 SHA-256、git HEAD 与 dirty 标记；
- 复现命令 = run.mjs 参数 + 镜像标签/指纹；--rebuild 强制重建以排除缓存差异；
- 同一快照重复执行结论应稳定；不稳定即按竞态类缺陷调查，不得以「重试通过」结案。

## 14. 尚未覆盖的空白与下一阶段

1. 真实 DSH Agent 执行链（模型、工作区、交付物）：待后续以受控环境专项验证，本工程 stub 不替代；
2. 跨物理主机与真实网络分区：需要多机环境，超出当前资源约束；
3. 长稳与资源泄漏（容器/卷/定时器泄漏）：下一阶段加入 soak 类用例；
4. 传输加密：产品未实现，不设用例；实现后再评估（SPEC.md:136）；
5. 人工网页入口鉴权的容器形态：当前依赖 canAccessHuman 测试放宽（ARCHITECTURE.md 第 6 节），
   下一阶段可在 E2E 中加回环豁免/口令用例，但不替代产品单测。
