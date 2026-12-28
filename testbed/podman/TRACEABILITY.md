# testbed/podman 需求追踪矩阵（TRACEABILITY）

> **历史快照说明（2026-12-29）**：本矩阵中的用例、参数和代码行号对应旧协议/旧路由实现，尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；本文中的验证映射不得视为当前协议下的验证结果。

> 状态：追踪规格，不是执行结果。本矩阵声明「需求 → 用例 → oracle/证据」的映射关系；
> 2026-12-25 独立 full 实跑结果（修复前 14 通过、FILE-002 失败为已知产品缺陷；DWM-DEF-001 修复后 full 15/15）记录在 [RESULTS.md](RESULTS.md)，本文不重复铺陈结论。
> 用例步骤与断言的权威来源是 cases/ 源文件与 --catalog 生成的 CASE_CATALOG.md；本文只给需求级映射与证据索引，
> 不复述具体断言步骤。引用行号基于 2026-12-25 工作区快照（HEAD fe5ad61，含未提交改动），可能随提交漂移。

## 1. 证据等级与阅读约定

- **A 级**：仓库内可直接核验——代码行号、SPEC.md 条款、既有测试断言。本文所有「代码证据」引用均属 A 级。
- **B 级**：由 A 级事实推理的实现预期，未经运行证实（如「容器暂停必然导致邀请超时」依赖 Podman 行为）。
- **C 级**：待执行验证的结论，一律以 RESULTS.md 实跑记录为准；本文出现 C 级即表示「尚未验证」。
- 用例 ID 与需求的权威对应关系以 cases/ 元数据 requirements 字段为准；本矩阵是设计期映射，若与最终用例元数据
  冲突，以代码为准并回改本矩阵（见第 6 节维护规则）。

## 2. 首批用例总览

首批 15 例：**LINK-001；ROUTE-001..007；FILE-001..002；AUTH-001..002；STATE-001；FAULT-001..002**。
每例元数据字段：priority / category / suites / requirements / purpose / preconditions / steps / expected。
拓扑参数：chain3（A-B-C）、chain4（A-B-C-D，maxHops=3 恰好到达）、fan3（A-B、A-C）；
新拓扑经 `Lab.createLab` 的 nodes/links 声明扩展。

## 3. 逐需求追踪

### 3.1 REQ-LINK-01 节点关联建立与管理

- **需求来源**：SPEC.md:95-98（互联口令发起关联、双向凭据交换、另一方向无需重复发起）、SPEC.md:174（重启加载重连）。
- **映射用例**：LINK-001。
- **验证目标**：两个容器节点经互联口令完成 peers/join，双方保存独立关联凭据并互相可见；凭据不进入
  任务视图、日志与报告；错误口令被拒绝且不留半关联。
- **代码证据（A）**：lib/node-service.mjs:698-710（handlePeerJoin 校验与双向凭据生成）、711-735（addPeer 发起流程、
  401/403 映射、SELF_PEER 防护）、647-670（凭据引用与 secretStore 强制）、181-188（loadPeers 持久化加载）；
  lib/node-http.mjs:132-136（join 路由用互联口令而非关联凭据）。
- **既有单测对照（A）**：test/node-network.test.mjs:83-114（关联持久化并可重连）、234-248（未关联请求 401、
  peersView 不回显互联口令 :240）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：互联在容器 DNS 地址（http://node-x:8657）上完成；
  凭据存于容器内凭据存储而非仓库。
- **优先级/套件（设计意图）**：P0；smoke+regression+full。

### 3.2 REQ-ROUTE-01 多跳到直接候选并回源

- **需求来源**：SPEC.md:99-101（邀请多跳转发、候选必须直连源节点、中间节点不接触结果）、SPEC.md:168-183。
- **映射用例**：ROUTE-001（chain3 多跳探针，A→B→C，C 直连 A 接受并回源）；
  ROUTE-002（chain4，maxHops=3 恰好到达 D 的边界验证）。
- **验证目标**：邀请沿声明链路逐跳转发（hopCount/previousHop 包装）；获授候选直连源节点 accept；
  结果与产物直连回源；中间节点任务列表不出现该任务；超出一跳的邀请不继续传播。
- **代码证据（A）**：lib/node-service.mjs:326-345（dispatchTask 向直接邻居发包装邀请）、370-396（handleOffer：
  去重/过期/跳数检查、排除 previousHop 与源节点 :388、转发 :386-393）、397-413（acceptFromSource 直连源节点）、
  428-487（executeRemoteTask 下载/执行/回传）；lib/node-http.mjs:137-140（offers 路由）、148-154（accept 路由）。
- **既有单测对照（A）**：test/node-network.test.mjs:83-114（多跳探针直连回源，中间节点无任务副本 :106）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：逐跳经过真实 bridge DNS 解析与 TCP；chain4 边界
  （maxHops=3 恰好到达 / 4 跳被拒）在容器时序下成立。
- **优先级/套件（设计意图）**：ROUTE-001 P0（smoke+regression+full）；ROUTE-002 P1（regression+full）。

### 3.3 REQ-ROUTE-02 唯一授予

- **需求来源**：SPEC.md:86（同一任务同一时间只允许一个授予；并发接受由源节点同步选择）、SPEC.md:176。
- **映射用例**：ROUTE-004（fan3 拓扑，B、C 同时 accept，源节点只授予其一）。
- **验证目标**：并发接受下恰有一个获授节点；落败者收到 ALREADY_GRANTED（409）；只有一个节点产生
  remote/ 任务副本；重复/迟到 accept 一律拒绝。
- **代码证据（A）**：lib/node-service.mjs:488-499（handleAccept 的 ALREADY_GRANTED 前置检查 :492）、
  500-514（候选入队；selfChecked 即决 :512）、516-522（决策窗口）、523-541（settle：选一个、其余拒绝 :533-537）、
  542-557（grantAcceptance 签发 attempt/peer 凭据）。
- **既有单测对照（A）**：test/node-network.test.mjs:134-152（两候选唯一授予、remote 副本恰一 :149-151）、
  281-298（顺序授予与 409 拒绝）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：跨容器并发 accept 的真实网络时序下唯一性仍成立。
- **优先级/套件（设计意图）**：P0；regression+full。

### 3.4 REQ-ROUTE-03 跳数/无候选结构化失败

- **需求来源**：SPEC.md:118（结构化错误码）、SPEC.md:175-179（超跳、过期、无候选语义）。
- **映射用例**：ROUTE-003（超跳数邀请不到达远端节点；无候选时 NO_CANDIDATE_CONNECTED；过期邀请丢弃不转发）。
- **验证目标**：失败以结构化错误码呈现（NO_CANDIDATE_CONNECTED / EXPIRED / HOP_LIMIT 语义），
  不伪造成功结果，不产生伪任务副本。
- **代码证据（A）**：lib/node-service.mjs:373-377（EXPIRED/HOP_LIMIT/DUPLICATE 判定）、346-357
  （expireAttempt：无候选失败码与建议动作 :355）、374（过期直接丢弃）；lib/node-http.mjs:137-140。
- **既有单测对照（A）**：test/node-network.test.mjs:116-132（超跳数）、193-232（过期丢弃不转发）、
  328-336（无候选失败）；test/work-routing.test.mjs:184-192（孤立节点失败、result 为 null）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：容器故障/隔离条件下失败码仍一致。
- **优先级/套件（设计意图）**：P0；smoke+regression+full。

### 3.5 REQ-ROUTE-04 失败不重试与并发隔离

- **需求来源**：SPEC.md:91（默认不自动重试获授后失败的任务）、SPEC.md:178（获授后失败不自动重试、不自动新建任务）。
- **映射用例**：ROUTE-005（获授节点执行失败后源任务失败、任务总数不增加）；
  ROUTE-006（chain3 并发 6 个独立 probe，检查结果不串任务并记录时延）；
  ROUTE-007（无本机 workRunner 时自动转发到 stub 节点并回传产物，主归属 REQ-WORK-01）。
- **验证目标**：失败传播为结构化错误且不触发新任务；并发任务互不串扰；自动转发保持摘要与产物回传闭环。
- **代码证据（A）**：lib/node-service.mjs:574-591（handleResult：失败分支 :579-581、幂等 :577、
  产物清单校验 :584-588）、346-357（到期处理含排队候选结算 :349-353）、516-522（acceptDecisionMs 窗口）。
- **既有单测对照（A）**：test/node-network.test.mjs:176-192（失败后任务数不变）、312-326（到期竞态授予）、
  338-346（acceptDecisionMs 钳制）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：真实进程定时器与容器调度下窗口语义稳定。
- **优先级/套件（设计意图）**：ROUTE-005 P1（regression+full）；ROUTE-006 P1（full）；ROUTE-007 P0（regression+full）。

### 3.6 REQ-FILE-01 文件传输闭环与边界

- **需求来源**：SPEC.md:40-44（input/output 交换区、Range、原子移动）、SPEC.md:154-158（流式上传、Range、恶意文件名）。
- **映射用例**：FILE-001（file-echo 跨节点闭环：输入下载→SHA-256 校验→输出回传→清单核对）；
  FILE-002（空文件、1 字节、1 MiB 随机二进制、Unicode 文件名的文档回显与 Range/HEAD 边界）。
- **验证目标**：跨容器文件字节一致；Range 返回 206/416 语义正确；空文件与二进制边界经真实网络/卷往返后仍一致。
- **代码证据（A）**：lib/node-service.mjs:451-463（file-echo 下载、长度与 sha256 校验、上传）、
  600-628（saveFileStream：FILE_TOO_LARGE :613、FILE_HASH_MISMATCH :619、FILE_CONFLICT :622、原子 rename :625）；
  lib/node-http.mjs:40-76（sendStoredFile：Range 解析、416 :49/57-61、206 :63、accept-ranges :69）。
- **既有单测对照（A）**：test/node-network.test.mjs:154-174（跨节点文件回显字节一致）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：空文件、1 字节、1 MiB 随机二进制经容器网络与卷往返的完整性；Range 前缀/后缀/非法/越界/HEAD 语义。后缀 Range 曾归因于产品缺陷 DWM-DEF-001（KNOWN_DEFECTS.md），已修复并回归通过。
- **优先级/套件（设计意图）**：FILE-001 P0（smoke+regression+full）；FILE-002 P1（full）。

### 3.7 REQ-WORK-01 通用 work 自动路由（stub runner）

- **需求来源**：SPEC.md:260-277（提交只需标题描述；本机优先；CANNOT_COMPLETE/无执行器时转发；无候选失败）。
- **映射用例**：ROUTE-007（workflow=work 自动路由；stub workRunner 由节点选项注入）。
- **验证目标**：work 任务本机不可完成时自动转网络（autoRoute 语义）；接收节点合并源与本地 Git 资源快照；
  产物经 attempt 凭据直连回源；本机成功时不广播。
- **代码证据（A）**：lib/node-service.mjs:238（autoRoute 判定）、280-288（本机 workRunner 调用与
  WORK_RUNNER_UNAVAILABLE）、293-295（WORK_CANNOT_HANDLE/WORK_RUNNER_UNAVAILABLE 触发转发）、
  319-325（routeToNetwork）、465-477（远端合并 work.resources 与执行）。
- **既有单测对照（A）**：test/work-routing.test.mjs:61-79（本机直接完成）、81-146（自动转发+资源合并+产物回传+接收可见）、
  169-182（本机成功不广播）。
- **局限声明（必须随结果披露）**：stub workRunner 只验证协议路由与回传链路，不代表真实 DSH Agent、
  不验证模型调用与工作区行为。
- **E2E 增量（C，执行证据见 RESULTS.md）**。
- **优先级/套件（设计意图）**：P0；regression+full。

### 3.8 REQ-AUTH-01 鉴权分离与凭据路由

- **需求来源**：SPEC.md:103（按路由分别校验）、SPEC.md:185-203（凭据生命周期与隔离）、AGENTS.md:53。
- **映射用例**：AUTH-001。
- **验证目标**：identity/offers 需关联凭据、peers/join 需互联口令、accept 需 offer 凭据、
  文件/result 需 attempt 凭据；缺失或错误 401，过期或终态 403；响应携带安全头；人工口令不能调用节点协议。
- **代码证据（A）**：lib/node-http.mjs:128-177（全部节点路由的凭据分流）、8-15（安全头：nosniff、
  no-referrer、DENY、no-store）；lib/node-service.mjs:671-679（authenticatePeerCredential）、
  680-685（checkOfferCredential：401/403）、686-691（checkAttemptCredential）。
- **既有单测对照（A）**：test/node-network.test.mjs:234-248（未关联 401、错误凭据 401、关联后 identity 200）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：容器形态下跨节点凭据 misuse（拿 A 的凭据调 B）被拒。
- **优先级/套件（设计意图）**：P0；smoke+regression+full。

### 3.9 REQ-AUTH-02 请求体边界与不泄密

- **需求来源**：SPEC.md:193-195（凭据明文不进入任务视图/目录/日志）、AGENTS.md:49、52（凭据不进报告/日志/回显）。
- **映射用例**：AUTH-002。
- **验证目标**：超大 JSON 体、非法 JSON、超限文件被结构化拒绝；任务视图与日志不回显任何凭据明文或哈希字段；
  报告产物经检查不含互联口令、关联凭据、offer/attempt 凭据。
- **代码证据（A）**：lib/node-http.mjs:5（MAX_JSON_BYTES=1MiB）、21-30（BODY_TOO_LARGE 413 / BAD_JSON 400）；
  lib/node-service.mjs:207-214（taskView 删除 offerTokenHash/attemptTokenHash）、613（FILE_TOO_LARGE）、
  619（FILE_HASH_MISMATCH）、626（publicFile 只含元数据）。
- **既有单测对照（A）**：test/node-network.test.mjs:240（peersView 不含互联口令）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：对报告与日志产物的自动脱敏扫描。
- **优先级/套件（设计意图）**：P1；full。

### 3.10 REQ-STATE-01 重启持久化

- **需求来源**：SPEC.md:43（remote/ 重启重新加载）、SPEC.md:174（重启后加载并重连）、SPEC.md:270（重启后可读）。
- **映射用例**：STATE-001。
- **验证目标**：容器（卷保留）重启后：任务记录与状态、远端任务副本、节点关联均可加载；关联可重连；
  已终态任务可查询；进行中的网络尝试按产品语义处理（不虚构成功）。
- **代码证据（A）**：lib/node-service.mjs:154-162（loadTasks，仅加载 UUID 目录且 task+state 齐全）、
  163-180（loadRemoteTasks，含旧格式占位 :62-71）、181-188（loadPeers）、189-192（seen-offers 过期清理）；
  752-756（reconnectPeers）。
- **既有单测对照（A）**：test/work-routing.test.mjs:143-145（重启后远端任务可见）；
  test/node-network.test.mjs:108-113（重启后关联加载并可重连）。
- **E2E 增量（C，执行证据见 RESULTS.md）**：named volume 上的真实重启（容器重建、卷复用）。
- **优先级/套件（设计意图）**：P0；smoke+regression+full。

### 3.11 REQ-FAULT-01 节点暂停不可用与恢复

- **需求来源**：SPEC.md:98（启动后尝试连接已保存节点）、SPEC.md:178（无候选失败语义）在故障条件下的延伸。
- **映射用例**：FAULT-001。
- **验证目标**：目标节点容器暂停期间，向其派发的邀请无响应/失败，源任务在短 TTL 下以结构化失败收场；
  恢复容器后关联可用、新任务可正常派发与完成。
- **代码证据（A）**：失败语义 lib/node-service.mjs:346-357（NO_CANDIDATE_CONNECTED）、680-685（凭据过期 403）；
  恢复语义 736-751（testPeer 在线/离线与 lastError）、752-756（reconnectPeers）。
- **测试设施（B 级）**：「podman pause 导致节点不可达」是 Podman 行为假设，非产品代码保证。
- **E2E 增量（C，执行证据见 RESULTS.md）**：本需求无既有单测对应，E2E 是首个验证层。
- **优先级/套件（设计意图）**：P1；full。

### 3.12 REQ-FAULT-02 网络断开与恢复

- **需求来源**：SPEC.md:98-102 的可达性假设与过期/重试语义在断网条件下的延伸。
- **映射用例**：FAULT-002。
- **验证目标**：bridge 网络断开期间，邀请投递与回源请求失败并被记录为结构化错误/警告，不产生悬挂状态；
  网络恢复后链路重建，新任务闭环成功。
- **代码证据（A）**：邀请失败仅告警不中断源流程 lib/node-service.mjs:336-341（Promise.allSettled + warn）、
  385-393（转发失败逐邻居容错）；回源失败路径 482-486（执行异常上报失败结果）。
- **测试设施（B 级）**：断开/恢复操作本身是测试编排（如 network disconnect/connect），属 Podman 行为假设。
- **E2E 增量（C，执行证据见 RESULTS.md）**：本需求无既有单测对应。
- **优先级/套件（设计意图）**：P1；full。

## 4. 风险 → 用例映射（补充视角）

| 风险 | 描述 | 承接用例 | 现状 |
| --- | --- | --- | --- |
| R1 时序竞态 | 到期与授予并发导致双授予或误过期 | ROUTE-004、FAULT-001/002 | 单测已覆盖进程内形态（A）；容器形态见 RESULTS.md |
| R2 凭据泄漏 | 凭据明文进入视图/日志/报告 | AUTH-001/002 + 报告脱敏检查 | full 报告密钥扫描 clean=true（RESULTS.md）；AUTH-001/002 通过 |
| R3 数据串任务 | 文件/结果落到错误任务目录 | FILE-001/002、ROUTE-005、ROUTE-006 | FILE-001、ROUTE-005、ROUTE-006 通过；FILE-002 曾是 Range 产品缺陷而非串任务，修复后通过（KNOWN_DEFECTS.md） |
| R4 故障悬挂 | 节点消失后任务/凭据状态悬挂 | FAULT-001/002、ROUTE-003 | 实跑通过，失败码与恢复证据见 RESULTS.md |
| R5 环境误报 | Podman/WSL 环境问题被记为产品缺陷 | 启动前基础设施失败 exit 2；用例异常按日志人工判读 | 基础失败分类已实装；运行中自动区分环境/产品仍未实现（B） |

## 5. 未覆盖空白（显式声明，不得默认为已覆盖）

1. 真实 DSH Agent / 模型执行链：无 E2E 用例；stub workRunner 不替代（SPEC.md:260-277 的单测仅覆盖路由与提示语义）。
2. 跨物理主机、真实网络分区、时钟漂移：无对应用例与计划。
3. 传输加密：产品明确不做（SPEC.md:136；AGENTS.md:3、53），不设用例。
4. 人工网页入口容器形态鉴权：受 canAccessHuman 测试放宽影响（见 ARCHITECTURE.md 第 6 节），仅产品单测覆盖。
5. 性能/容量/长稳：无对应用例。
6. 工作流 admission/selfChecked 快照链路：首批 E2E 不覆盖，依赖 test/node-configuration.test.mjs 等既有单测。
7. 全局能力目录、自动重试、对外取消：产品明确不做（SPEC.md:134-142），不设用例。

## 6. 追踪维护规则

- 新增用例必须填写 requirements 字段；缺失即视为元数据缺陷，--catalog 应能暴露。
- SPEC.md 需求修订时：先更新本矩阵映射，再调整 cases/，最后重生成 CASE_CATALOG.md。
- 本矩阵只维护「映射与证据」，不记录执行结果；执行结果唯一落点是 RESULTS.md。
- 发现映射与 cases/ 元数据不一致时，以代码为准修订本矩阵，并在交付说明中披露差异。
