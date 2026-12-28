# testbed/podman 设计评审记录（DESIGN_REVIEW）

> **历史快照说明（2026-12-29）**：本文档中的协议字段、行号与设计判断对应旧实现，尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；本文中的验证结论不得视为当前协议下的验证结果。

> 组织方式：调研 → 明确提案 → 自我质疑 → 调查与最小验证 → 最终提案/决定。
> 证据等级：**A** = 仓库内可直接核验（文件:行号、SPEC 条款、既有测试）；**B** = 由 A 推理、未经运行证实；
> **C** = 待执行验证，结论以 testbed/podman/RESULTS.md 为准。
> 诚实声明：本文所有「待执行验证」条目在实跑结果产出前不构成任何通过声明（AGENTS.md:45）。
> 行号基于 2026-12-25 工作区快照（HEAD fe5ad61，git status 显示 lib/、test/ 等多文件有未提交改动），
> 行号可能漂移，引用时以文件内容为准。
> **执行后记（2026-12-25）**：独立 full 实跑 14/15 通过，唯一失败为已确认的产品缺陷
> [DWM-DEF-001](KNOWN_DEFECTS.md)（FILE-002 Range 后缀）；结果与证据见 [RESULTS.md](RESULTS.md)。
> 下文“待执行验证”保留为设计阶段记录，实际状态以 RESULTS.md 为准。
> **修复后更新（2026-12-25）**：DWM-DEF-001 已修复（lib/node-http.mjs 的 Range 解析），修复后 FILE-002 与 full 复跑通过（full 15/15）；证据见 [RESULTS.md](RESULTS.md) 第 6 节。

## 1. 调研（仓库事实）

### 1.1 被测协议与代码事实（均为 A 级）

| 事实 | 证据 |
| --- | --- |
| 单节点单服务单端口：一个 NodeService、一个端口、一个节点工作目录 | SPEC.md:9-12；lib/node-service.mjs:101-121 |
| 节点协议路由与鉴权分流：identity/offers 用关联凭据，peers/join 用互联口令，accept 用 offer 凭据，文件/result 用 attempt 凭据 | lib/node-http.mjs:128-177；SPEC.md:103 |
| 无传输加密：节点协议仅鉴权不加密，按可信局域网/VPN 处理 | AGENTS.md:3、53；SPEC.md:136、196 |
| 命令/任务路由：work 任务本机优先，WORK_CANNOT_HANDLE / WORK_RUNNER_UNAVAILABLE 时自动转发 | lib/node-service.mjs:238、280-288、293-295、319-325 |
| 唯一授予与候选窗口：并发接受同步选择，selfChecked 偏好，到期竞态结算 | lib/node-service.mjs:488-557；SPEC.md:101 |
| 凭据生命周期：offer/attempt 随机 32 字节、SHA-256 哈希入库、401/403 语义、终态失效 | lib/node-service.mjs:329-330、542-557、680-691 |
| 生成源指纹相关：任务文件 sha256 校验、原子写入、同名冲突拒绝 | lib/node-service.mjs:600-628 |
| 只读/安全响应头：nosniff、no-referrer、X-Frame-Options DENY、no-store | lib/node-http.mjs:8-15 |
| 默认监听 127.0.0.1:8657，回环豁免集合 | index.js:89；lib/node-configuration.mjs:9、34、41；test/node-configuration.test.mjs:47-54 |
| 请求体与文件边界：1MiB JSON 上限、FILE_TOO_LARGE/HASH_MISMATCH/CONFLICT、Range 416/206 | lib/node-http.mjs:5、21-30、40-76；lib/node-service.mjs:613、619、622 |
| 明确不做的能力：传输加密、多跳中继、全局能力目录、每任务独立端口、凭据入任务 | SPEC.md:134-142 |
| 既有测试基线：进程内多节点集成测试 20 例（node-network 14 + work-routing 6），覆盖多跳/唯一授予/文件/鉴权/路由 | test/node-network.test.mjs、test/work-routing.test.mjs；package.json:39 |
| 仓库卫生与诚实约束：运行数据不入仓库；不得把未运行验证写成通过 | AGENTS.md:45、54 |

### 1.2 既有测试的盲区（E2E 的立项依据）

- 既有集成测试在**单进程内**起多个 NodeService + 回环 HTTP（test/node-network.test.mjs:44-61），
  不经过真实网络栈：无 DNS 解析、无容器边界、无独立文件系统、无法注入暂停/断网故障。
- work 执行器在单测中是进程内 stub（test/work-routing.test.mjs:64-67）；真实 DSH Agent 行为不在任何自动化内。
- 故障语义（节点暂停、网络断开）完全没有自动化覆盖。
### 1.3 既有自动化覆盖盘点（E2E 对照基线，均为 A 级）

| 既有测试文件 | 规模 | 覆盖要点 | 与 E2E 的关系 |
| --- | --- | --- | --- |
| test/node-network.test.mjs | 357 行 / 14 例 | 多跳探针直连回源、超跳数、唯一授予、file-echo、失败不重试、过期丢弃、鉴权 401、selfChecked 偏好窗口、顺序授予 409、dispose、到期竞态、无候选、acceptDecisionMs 钳制、accept 超时跟随 offer | E2E 对照基线；容器形态复核关键路径 |
| test/work-routing.test.mjs | 209 行 / 6 例 | work 本机直接完成、自动转发+资源合并+产物回传+接收可见、selfChecked 记录、本机成功不广播、无候选失败、工具输入面 | 同上；stub 注入方式一致 |
| test/node-linking.test.mjs 等 | — | 口令轮换、凭据生命周期、关联管理 | 凭据语义对照 |
| test/node-configuration.test.mjs | — | 默认 8657、回环豁免边界、保存/检查/应用 | 人工入口侧鉴权对照（E2E 不重复） |

结论：协议逻辑分支已有较密单测网；E2E 的增量价值集中在容器网络/DNS/卷/故障注入四个单测盲区，
因此用例设计以「跨容器才成立的性质 + 关键端到端路径 + 故障」为主，不重复堆叠分支用例。

## 2. 明确提案（第一版）

在 testbed/podman/ 建一套 Podman 容器化多节点 E2E 测试工程：

1. **被测对象**：当前 lib/ 的真实 NodeService + NodeRequestRouter，容器内实例化（node/agent.mjs），
   不重写协议逻辑、不用测试替身替代产品代码。
2. **拓扑与隔离**：每用例新建独立 bridge 网络 + 3–4 个节点容器 + 每节点独立 named volume；
   冻结拓扑 chain3 / chain4（maxHops=3 恰好到达）/ fan3；Lab.createLab nodes/links 声明式扩展。
3. **双通道**：控制面走回环动态发布控制口（设计值 8658）供主机编排与故障注入；每节点另发布 8657
   供宿主负例请求；数据面只在 bridge 网络内用 DNS alias（node-a:8657 等）真实 HTTP 通信。
4. **可复现性**：镜像从当前源码构建，报告记录源文件 SHA-256 与 git 状态；--rebuild 强制重建。
5. **容器加固**：非 root、read-only rootfs、cap-drop ALL、no-new-privileges（以最终代码为准）。
6. **用例体系**：首批 15 例（LINK/ROUTE/FILE/AUTH/STATE/FAULT），元数据含 priority/category/suites/
   requirements/purpose/preconditions/steps/expected；--catalog 生成 CASE_CATALOG.md；
   smoke/regression/full 三套件；报告 report.json/junit.xml/summary.md/logs 默认写系统临时目录。
7. **文档**：README（操作）、ARCHITECTURE、TEST_STRATEGY、TRACEABILITY、DESIGN_REVIEW、RESULTS（实跑后）。

## 3. 自我质疑（对提案的攻击面）

| # | 质疑 | 评估 |
| --- | --- | --- |
| Q1 | 容器内怎么跑真实节点服务？DSH 依赖会不会把测试拖成「完整 DSH 部署」？ | NodeService 核心不依赖 DSH（SPEC.md:122 可维护性边界：核心对象与状态机位于 lib/node-service.mjs，不依赖 DSH/QQ/浏览器，A 级）。容器内只需 NodeService+NodeRequestRouter+凭据存储适配；work 执行器用 stub 注入（注入点 node-service.mjs:280-288，A 级）。成立，但 agent.mjs 的凭据存储实现是新增面，需最小实现并自证不泄密。 |
| Q2 | 控制口 8658 与节点 8657 双发布是否引入额外攻击面或混淆？ | 两者都只发布在回环（设计约束），宿主侧 8657 仅负例；bridge 网络不外露。控制面 canAccessHuman 固定允许是测试妥协，必须在文档显式声明（ARCHITECTURE.md 第 6 节）。风险可控。 |
| Q3 | 每用例重建网络/容器/卷，成本是否可接受？ | 3–4 个轻量容器 + 镜像复用（--node-image 固定标签，--rebuild 才重建），单例分钟级；隔离收益大于成本。镜像构建耗时用缓存与指纹记录控制。 |
| Q4 | stub workRunner 是否让 ROUTE/WORK 用例失去意义？ | 不失意义但必须限定结论：验证的是协议路由、资源合并、凭据回传链路；不验证模型与 DSH Agent。局限随报告披露（TRACEABILITY.md 3.7）。 |
| Q5 | Podman on Windows（WSL）环境本身会不会成为不稳定因素？ | 会。对策：环境自检入口准则、环境性失败与产品失败分开归类、失败保留现场（TEST_STRATEGY.md 第 8、10 节）。 |
| Q6 | 无传输加密前提下，把凭据放进容器网络流量是否放大风险？ | 测试环境内节点互信为可信局域网假设，与产品部署假设一致（AGENTS.md:53）；bridge 网络不跨主机、凭据不进报告/仓库（AGENTS.md:49、52）。AUTH-002 增加报告脱敏扫描。 |
| Q7 | 用例会不会与既有单测大量重复？ | 分工原则：单测保分支，E2E 只测「跨容器才成立」的性质 + 关键端到端路径 + 故障注入（TEST_STRATEGY.md 第 4 节）。重复项显式列为对照基线而非新证据。 |

## 4. 调查与最小验证（已完成 / 待执行）

### 4.1 已完成的静态核验（A/B 级）

- 通读 lib/node-service.mjs（793 行）、lib/node-http.mjs（185 行）、test/node-network.test.mjs（357 行）、
  test/work-routing.test.mjs（209 行）、SPEC.md、docs/DETAIL.md、AGENTS.md、package.json，确认第 1.1 节全部事实。
- 确认协议关键路径都有既有单测对照（TRACEABILITY.md 第 4 节表），E2E 立项依据成立（第 1.2 节盲区）。
- 确认仓库无 testbed/ 目录、无 Podman 相关既有代码，本工程为全新增量，不触碰现有实现文件。
- 确认 NodeService 构造参数支持 secretStore 注入与 acceptDecisionMs 等测试钩子（node-service.mjs:102-121），
  容器内无需修改产品代码即可实例化（B 级推断，待 agent.mjs 落地证实）。
- 确认配置钳制允许测试使用短 TTL：offerTtlMs 下限 50ms、taskDeadlineMs 下限 100ms、maxHops 0–16
  （node-service.mjs:132-136，A 级），故障/到期类用例无需改产品默认值。

### 4.2 待执行验证项（C 级，一律「待执行验证，见 RESULTS.md」）

1. 节点镜像可从当前源码构建且容器内节点服务可启动监听（agent.mjs + Containerfile）。
2. 控制口 8658 编排链路与 8657 负例发布的实际行为与清理顺序。
3. 容器加固选项（非 root、read-only rootfs、cap-drop ALL、no-new-privileges）实际生效。
4. 全部 15 个用例的实跑结论（LINK-001；ROUTE-001..007；FILE-001..002；AUTH-001..002；STATE-001；FAULT-001..002）。
5. chain4 maxHops=3 恰好到达与超跳拒绝的容器时序表现。
6. fan3 并发接受唯一授予在真实网络时序下的稳定性。
7. FAULT-001/002 的暂停/断网/恢复全流程。
8. 报告产物（report.json/junit.xml/summary.md/logs）的凭据脱敏扫描。
9. 源文件 SHA-256 + git 状态指纹记录与 --rebuild 复现链路。

### 4.3 备选方案与否决理由（B 级决策记录）

| 备选方案 | 否决理由 |
| --- | --- |
| 完整 DSH + 真实模型做第一版 | 过重：引入模型可用性、凭据服务、插件加载等大量无关变量；协议验证不需要；且模型输出不确定，oracle 不可稳定。stub workRunner 先验证协议层，真实执行链留待后续专项。 |
| 宿主机多进程模拟节点 | 不检验容器网络与 DNS：回环/本机进程间通信绕过了本工程的核心价值（bridge DNS、容器边界、独立卷）；与既有单进程集成测试同质化。 |
| 只用 podman-compose 编排 | compose 文件难以表达「每用例动态建网/建卷、故障注入步骤、独立 DNS 断言、临时报告目录、按用例生命周期清理」；Lab 编程式生命周期控制力更强，compose 只适合静态拓扑。 |
| 虚拟机多主机真实组网 | 成本与资源不允许：多 VM 的启动、镜像分发、主机间网络配置远超单机验证收益；跨物理主机属后续范围（AGENTS.md:3）。 |

## 5. 最终提案 / 决定

采纳第 2 节提案（经第 3 节质疑修正后），核心决定：

1. 被测对象锁定当前 lib/ 真实 NodeService + NodeRequestRouter；协议逻辑零重写。
2. 隔离模型：用例 = 独立 bridge 网络 + 3–4 容器 + 独立卷；双通道（控制 8658 回环 / 数据面 DNS alias）。
3. work 类用例注入 stub workRunner，结论边界随报告强制披露。
4. 可复现性：源码构建镜像 + SHA-256/git 指纹 + --rebuild；报告默认临时目录。
5. 诚实纪律：本文与全部文档不含任何未运行的通过声明；实跑结论唯一落点 RESULTS.md。
6. 边界外事项（传输加密、多主机、真实 DSH、性能）显式列入空白，不隐性默认为已覆盖。
### 5.1 决策记录（决定 → 依据 → 等级）

| 决定 | 依据 | 等级 |
| --- | --- | --- |
| 用真实 lib 代码而非协议替身 | 第 1.1 节全部事实可在当前代码定位；测试替身会随产品漂移 | A |
| 双通道（控制 8658 回环 / 数据面 DNS alias） | 编排需要主机可达性；数据面价值在真实网络栈（第 1.2 节盲区） | A/B |
| 每用例独立网络+容器+卷 | 故障用例（FAULT-*）需要可破坏环境；隔离杜绝状态泄漏 | B |
| stub workRunner + 强制局限披露 | 模型不可用且不确定；协议层可确定验证（Q4） | A/B |
| 报告默认临时目录 | AGENTS.md:54 仓库卫生 | A |
| 首批 15 例、12 条需求 | 与 TRACEABILITY.md 映射一致；故障族为 E2E 独有覆盖 | A/B |
| 文档不写通过声明 | AGENTS.md:45 诚实约束 | A |

## 6. 最终验收标准（供根代理验收时核对）

- [x] 五份规格文档（本文 + ARCHITECTURE/TEST_STRATEGY/TRACEABILITY + README）齐备且互相一致：
      用例 ID、需求 ID、套件名、目录结构在四份文档与 CASE_CATALOG.md 间无冲突。
- [x] TRACEABILITY.md 中 12 条需求（REQ-LINK/ROUTE-01..04/FILE/WORK/AUTH-01/02/STATE/FAULT-01/02）
      全部有 ≥1 个用例映射，无孤儿需求；空白项（第 5 节）显式列出。
- [x] run.mjs CLI 参数齐备：--suite/--case/--list/--catalog/--report-dir/--node-image/--rebuild/--verbose/--keep-lab；
      默认报告目录不在仓库内。
- [x] 用例元数据九字段齐备，--catalog 可重生成 CASE_CATALOG.md 且与 cases/ 一致。
- [x] 镜像构建记录源文件 SHA-256 与 git 状态。
- [x] 实跑后 RESULTS.md 已记录逐例结论与失败分析。
- [x] 失败用例保留原始日志与断言输出，无弱化 oracle 的痕迹。
- [x] 仓库卫生：testbed/podman/ 内无运行数据、凭据、node_modules、报告残留（--report-dir 默认临时目录）。

## 7. 遗留风险登记

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| 行号引用随未提交改动漂移 | 低 | 全部文档已声明快照日期与 HEAD；引用以内容为准 |
| Podman/WSL 环境波动导致误报 | 中 | 环境自检入口准则 + 环境性失败归类（TEST_STRATEGY.md 8/10 节） |
| 核心实现与冻结设计出现偏差（如端口、卷路径） | 中 | 以最终代码为准的原则已写入各文档；偏差时回改规格并披露 |
| stub 语义被误读为真实 DSH 验证 | 中 | TRACEABILITY.md 3.7 与 RESULTS.md 强制披露局限 |
