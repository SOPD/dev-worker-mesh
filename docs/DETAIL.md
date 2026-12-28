# dsh-dev-worker-mesh 行为说明

dev-worker-mesh 是运行在 DSH 中的多节点任务插件：提交任务只需标题和描述，可选目标节点（节点 ID）与已发布工作流的精确名称。无目标时节点先根据本机环境、资源与已发布工作流做本机优先判断，不能本机执行才按固定路由规则向已关联节点广播任务邀请；任务仍只由一个获授节点执行，结果与产物默认提交到源节点中该任务的任务文件夹。安装与快速开始见 [README.md](../README.md)，本文说明当前行为与边界。

## 术语

- **协作网络**：由已关联节点通过节点关联互联构成的去中心化网络；既指 worker 节点互联的网络机制，也指参与互联的节点所构成的实体。
- **节点**：一个具有独立 `nodeId` 的插件实例，经节点关联加入协作网络。**关联节点**：已交换并保存关联凭据的直接邻居。
- **源节点**：提交任务、保存该任务的任务文件夹并接收结果的唯一节点。**候选**：收到任务邀请、可以评估是否接受的已关联节点。**执行节点 / 获授节点**：被源节点唯一授予执行权的节点。**中间节点**：收到邀请但本机不适合执行、只继续转发的节点。
- **任务定向**：任务可携带的可选 `targetNodeId`（目标节点 ID，UUID）与 `workflowName`（已发布工作流的精确名称）。任务没有跨节点的工作流编号，没有全局能力目录或除直连发现外的自动目录，任务绑定仍只用工作流精确名称。
- **工作流绑定**：任务在某节点执行时，记录该节点本地已发布工作流的 ID、名称与修订（`selectedWorkflow`）；任务本身只保存要求名称。节点内未归档的已发布工作流名称唯一，不同节点可以同名。
- **工作模式（workMode）**：节点对未指定名称任务的处理方式：`resource`（按资源适配推断，默认）、`workflow-auto`（只能从获准且匹配的工作流中选择并绑定）、`workflow-strict`（不本机执行无名称任务）。
- **工作流调用范围（access）**：哪些源节点可以调用某工作流：`public` / `owner` / `explicit` / `nodes`；调用方是任务的源节点；默认 `owner`。范围随发布修订生效。
- **调度许可（schedulingGuidance）**：写在节点生效配置、作用于该节点所有任务的 worker 提示档位：`declared`（仅声明）/ `inferred`（自动推断，默认）/ `global`（全局）。只改变 worker 提示，不改变访问权限。
- **允许转发 / 允许执行（allowForward / allowExecute）**：节点策略开关，默认都开启。allowForward 只限制把别人的邀请转发给本节点关联节点；allowExecute 限制本节点的一切本地工作（包括源节点自己的本机执行）；发起自己的任务不受两者限制。
- **提交结果**：任务完成后的结果提交。默认且当前唯一的去向是任务源节点：结果摘要与结果文件直接写入源节点该任务的任务文件夹（`output/`），不经过中间节点，也不需要选择接收节点。
- **任务邀请（offer）**：请节点评估是否接受任务的邀请；收到邀请不等于执行。
- **路由历史**：当前邀请分支从源节点开始经过的节点 ID 集合（含源节点与当前节点）。**广播目标** = 当前全部关联节点 − 路由历史。**广播**是向所有广播目标并发发送同一邀请；任务仍只由一个节点执行。
- **本机适配推断**：不调用工具、不探索，只依据任务与本机环境、资源、已发布可用工作流判断 `local`（本机执行）或 `forward`（转发邀请）。适用于 `resource` 工作模式与候选接取判断；指定名称且本机唯一可用时不经过推断。
- **直连节点发现（peer discovery）**：关联成功后双方交换节点基本信息（nodeId、名称、描述、地址、协议版本）与对当前调用方可见的已发布工作流摘要（名称、说明、修订、自检状态），缓存在对端的发现信息中；面板节点互联区可查看并刷新。没有全局能力目录、跨节点工作流 ID 或除直连关联外的自动发现；任务仍按工作流名称绑定。
- **入站屏蔽（blocks）**：节点按精确 IP 或节点 ID 拦截入站节点协议请求，持久化在 `blocks.json`；只拦截 `/api/node/v1/*`，不影响人工页面，也不阻止本机主动访问对方。

## 任务路由

- 普通任务缺省为通用 `work` 任务，提交只需标题和描述，可选 `targetNodeId`、`workflowName`、`selectionMs`、`taskDeadlineMs`。对外状态为 `queued → dispatching → running → succeeded/failed`，任意非终态可取消。
- **无目标、有名称**：按保存后的名称精确匹配本机已发布工作流。本机唯一可用且允许执行（执行许可、就绪、执行器可用、工作流引用资源完整、调用范围允许）时，绑定本机工作流直接执行，不做适配推断、不广播；只有不能本机执行才广播。名称在本机不唯一或不存在时不猜测，转由网络处理。
- **无目标、无名称**：按工作模式判断。
  - `resource`（默认）：执行前以一次单轮、无工具、不探索的模型调用做适配推断；输入只有任务标题/描述与本机生效配置的环境、资源与已发布可用工作流摘要（按调用方过滤，排除 explicit-only），不含任何凭据、口令、凭据引用或网络地址。只有存在与任务目标明确匹配且本机环境资源支持的已发布可用工作流时才判 `local`，否则或无法确定时判 `forward`。模型或推断失败时任务以 `FIT_ASSESSMENT_FAILED` 失败，不广播。
  - `workflow-auto`：只能从调用源节点获准、排除 explicit-only 且经推断匹配的工作流中选择并绑定；匹配不到或无候选时广播，不回退通用 work；推断失败时任务失败，不广播。
  - `workflow-strict`：无名称任务不本机执行；目标为本机时直接失败，否则广播。
  - 执行许可关闭或未就绪时：广播（源节点发起自己的任务不受限制）；目标为本机时失败。
- **有目标**：非目标节点绝不接受，也不能被源节点授予；目标可经多跳转发到达；目标不能执行（许可、就绪、匹配、资源等原因）时任务最终失败，不回退其他节点或源节点；目标为本机时只做本机判定，可执行则执行，不可执行则失败且不广播。
- **广播后源不参与候选**：源节点确认不能本机完成后才广播，广播后不再本机执行。程序按 `当前全部关联节点（有 baseUrl） − 路由历史` 计算广播目标；`online=false` 不排除，缺少出站关联凭据只记录警告；没有最大跳数限制。每跳收到邀请先校验去重、将自己的节点 ID 加入历史，再仅向未在历史中的直接关联节点转发同一 offer。AI 不执行转发、不选择广播目标、不调用广播工具。多个远端候选仍唯一授予，按自检优先、最早到达选择，不做负载均衡。
- **失败语义**：执行一旦开始或获得执行资格后失败，任务就终止并汇报原因，不自动广播、不重试、不换工作流、不重选。只有执行前判断本机不适合（推断 forward、名称不唯一可用、模式限制等）才可能广播。
- **去重与唯一执行**：同一 offerId 在节点本地只处理一次（`seenOffers` 以统一 `expiresAt` 过期）；不同分支把同一 offerId 再次送达已见过它的节点时忽略。所有广播目标都只是候选，最终只授予一个节点执行，不存在多节点同时执行并汇总。
- **两个时间**：`taskDeadlineMs` 是任务从 `createdAt` 起的生命周期，创建时固化为 `spec.expiresAt`，默认 2 小时；`selectionMs` 是遴选窗口，默认 30 秒，可按节点配置或任务覆盖。派发时 `selectionDeadline = min(派发时刻 + selectionMs, expiresAt)`。
- **遴选**：`selectionDeadline` 之前到达的 accept 全部排队，不提前授予；到点有候选时按 `selfChecked=true` 优先、否则最早到达唯一授予，其余返回 409；到点没有候选则继续等待。超过遴选时间后，第一个到达的有效 accept 立即获授，其后到达的拒绝。到 `expiresAt` 仍未授予则废弃等待并返回 `NO_CANDIDATE_CONNECTED`；广播目标集合为空时立即失败（目标存在但缺少出站凭据或发送失败只记录警告）。
- **统一过期**：offer 临时凭据、授予后的 attempt 凭据、offer 接受窗口与执行截止全部使用同一 `expiresAt`；到达或超过该时间，邀请被丢弃、凭据失效、排队候选被拒绝、已授予任务以 `EXECUTION_TIMEOUT` 失败。只有一个日期来源，不再有 offerTtl、遴选窗口另行过期或跳数截断配置。
- **广播结果与重启恢复**：广播完成后每个目标的派发结果（是否送达、接受、转发与原因或错误码，不含任何凭据）写入当前 attempt 的 `dispatchResults`，与诊断性拒绝的 `diagnosticRejections` 一起可在任务视图读取；节点服务重启后按持久化的 `selectionDeadline` 与 `expiresAt` 重建遴选/过期/执行定时器，无法恢复的非终态任务与中断中的远端执行任务以 `NODE_RESTARTED` 失败。
- 内置 `probe`（不调用 AI/命令，直接返回文本）与 `file-echo`（文件上传下载闭环）仅作节点连通性/文件验证，不参与适配推断，也不是普通任务前置。
- 源节点不自动拆解任务；授予后失败不自动重试，返回结构化错误码（如 `NO_CANDIDATE_CONNECTED`、`FIT_ASSESSMENT_FAILED`、`EXECUTION_TIMEOUT`、`WORK_POLICY_REVOKED`、`WORKFLOW_BINDING_INVALID`）。

## 节点关联与多跳邀请

**关联**：没有自动局域网发现。一方在“节点配置 → 节点互联”（或 `dev_worker_peer_add`）输入对方地址与互联口令发起关联，只需一方发起；成功后双方交换并保存独立关联凭据。节点启动后加载关联并尝试重连；已关联节点通过节点关联互联构成协作网络。移除关联立即撤销该方向凭据，轮换互联口令只影响新关联。

**任务邀请（offer）**：源节点确认本机无法完成后向关联节点发送；每跳按术语中的固定广播规则继续转发，offer 体保持原样，并携带任务的目标节点与工作流名称要求（如有）。节点协议版本为 4，包装携带 `routeHistory`；offers 路由校验认证来源节点与历史末项一致，协议版本不一致的邀请直接被拒绝，关联节点需使用同一版本。

**接受与授予**：候选节点必须直连源节点接受；任何持有有效邀请且能直连源节点的节点都可以竞态接受，源节点按 `selectionMs` 遴选唯一授予：

- 遴选窗口内到达的候选全部排队等待；窗口到点按 `selfChecked=true` 优先、否则最早到达授予一个，其余拒绝。
- 窗口结束后第一个到达的有效 accept 立即获授，之后到达的拒绝。
- 任务带目标时，非目标节点的 accept 被拒绝（`TARGET_MISMATCH`）；任务要求工作流名称时，候选必须回传与要求名称一致的本地绑定（本地工作流 ID 与修订），否则不接受。
- accept 请求超时跟随邀请剩余有效期（剩余时间加 5 秒余量），不会在等待授予时提前断开。
- `expiresAt` 到达后，邀请、offer 凭据、排队接受与授予尝试全部失效；有效期内无候选接受时以 `NO_CANDIDATE_CONNECTED` 失败。
- `selfChecked` 自报只是偏好信息，不是源节点对候选的远端验证，不改变鉴权与信任边界。

**诊断性拒绝**：节点不能接受邀请且没有允许的转发动作时（如允许转发与允许执行都关闭、或目标就是本节点而本机不能执行），向源节点发送诊断性拒绝；源节点记录日志并把拒绝写入当前 attempt 的 `diagnosticRejections`，不改变任务状态。

**执行与提交结果**：授予后源节点向获授节点签发 attempt 凭据，覆盖输入下载、产物上传与结果提交，任务终态或 `expiresAt` 后失效。结果摘要与结果文件默认且只提交到源节点该任务的任务文件夹（`tasks/<任务ID>/output/`），不经过中间节点；执行节点把任务写入本机 `remote/<源节点ID>/<任务ID>/` 并出现在其任务中心，并记录自己本地的 `selectedWorkflow` 绑定。通用 work 候选若被授予，执行前已在自己的本机做过相应判断（名称绑定或工作模式推断）并回报匹配结果。

**关键默认值**：任务过期 `taskDeadlineMs` 默认 2 小时（最小 100ms）；遴选时间 `selectionMs` 默认 30 秒（可按节点默认配置或任务覆盖，0–24 小时）；没有 `offerTtlMs`、`maxHops`、`acceptDecisionMs` 独立配置。

## 直连节点发现与入站屏蔽

**发现交换**：`addPeer` 关联成功后双方做一次双向发现交换；`testPeer` 成功后也刷新 `peer.discovery`；`reconnectPeers` 复用 `testPeer`，重启后自动刷新。交换失败只记录 `peer.discoveryError`，不让已建立的关联失败。

- `GET /api/node/v1/identity` 仍用关联凭据鉴权，响应在原有 `nodeId`/`baseUrl`/`protocolVersion` 基础上增加扁平字段 `name`、`description`、`workflows`、`generatedAt`。
- 新增 `POST /api/node/v1/discovery`（关联凭据鉴权）：请求 `{protocolVersion, discovery}`，响应 `{ok:true, protocolVersion, nodeId, discovery}`；`discovery` 为用户已认证节点发出的同一扁平摘要。接收方校验 `discovery.nodeId` 等于认证来源节点、`protocolVersion=4`，保存到 `peer.discovery` 并返回本节点对调用方过滤后的 discovery；发起方也保存对端返回的 discovery。
- `workflows` 是当前节点未归档、已发布、且对认证调用方允许（调用方 = 对端 nodeId，显式调用语义）的工作流摘要，字段仅 `{name, description, revision, selfChecked}`，不含工作流 ID、资源、权限、flow、调用范围名单、凭据或额外网络地址，也不共享本地 observed 网卡地址/hostname。范围判断复用 access-policy 的调用方范围判断：`owner` 对远端不可见、`explicit` 在发现列表按显式调用可见、`nodes` 仅名单内、`public` 可见；草稿/归档不可见。节点名称/描述取 applied 配置。
- `peer.discovery` 存储形状为 `{nodeId, name, description, baseUrl, protocolVersion, workflows, generatedAt, fetchedAt}`；peer 记录新增 `discovery` 与 `discoveryError`，`peersView` 原样透出（不含任何凭据）。
- RPC 契约：`nodePeers.discover {nodeId} -> {peer}`（失败时 RPC 抛错，`peer.discoveryError` 已记录）；`nodeBlocks.list {} -> {blocks}`；`nodeBlocks.add {kind, value} -> {block, blocks}`；`nodeBlocks.remove {kind, value} -> {ok:true, blocks}`；`nodePeers.list` 保持现有 `{peers}` 且 peer 带 `discovery`/`discoveryError`。面板节点互联区可查看发现信息并“刷新信息”。

**入站屏蔽**：节点根目录 `blocks.json` 持久化 `{schemaVersion:1, entries:[{kind:'ip'|'nodeId', value, createdAt}]}`。可添加/移除精确 IP 或节点 ID（UUID，小写归一）；自屏蔽节点 ID 报 `BLOCK_SELF`，重复报 `BLOCK_ALREADY_EXISTS`（409），不存在报 `BLOCK_NOT_FOUND`（404），非法 kind/value 报 400。IPv4/IPv6 归一化：IPv4-mapped IPv6（`::ffff:127.0.0.1`）等价 IPv4；IPv6 规范化；可去方括号/zone；不支持 CIDR/域名/端口。加载时忽略非法条目并去重。

**屏蔽语义**：只拦截入站节点协议 `/api/node/v1/*`；命中返回 HTTP 403 JSON `{ok:false, error:{code:'NODE_BLOCKED', message:'当前来源已被本节点屏蔽。'}}`。IP 只取 `req.socket.remoteAddress`，绝不读 `x-forwarded-for`/`forwarded`/`x-real-ip`；人工页面和 `/api/node-tasks` 不拦。节点 ID 只能在两种可信情形下判断：关联凭据认证成功后得到的 nodeId；或 `peers/join` 通过互联口令验证后报文体里的 nodeId。`x-node-id` 头本身不可信。覆盖 identity、discovery、offers；accept/reject 在凭据有效后按报文体 nodeId 拦截；任务详情、文件与结果接口在 attempt 凭据验证后按 `auth.grantedNodeId` 拦截；相关 NodeService 核心方法也要防御性检查。不删除已有 peer、凭据或关联，也不改动出站 testPeer/discovery/广播行为——只禁止对方对本节点发起连接。

**边界**：发现交换共享节点基本信息（nodeId、名称、描述、baseUrl、协议版本）与对当前调用方可见的已发布工作流摘要（名称、说明、修订、自检状态）；工作流摘要不含工作流 ID、资源、权限、flow、调用范围名单、凭据或额外网络地址，不共享本地 observed 网卡地址/hostname，也不泄露草稿/归档工作流。屏蔽不是对恶意节点的技术防御：对方可换 IP/ID 或持有效凭据；IP 匹配在反向代理/NAT 下可能误伤或失效。

## 任务工作区、worker 简报与 DWMWorkspace

- 每个任务一个独立 UUID 目录 `tasks/<任务UUID>/`，包含 `task.json`、`state.json`、`input/`、`output/`、`workspace/`、`tmp/`；任务 ID 使用 UUID，避免名称冲突和路径穿越。
- worker 的工作目录是该任务的 `workspace/`（任务工作区）；最终交付物目录为 `workspace/deliverables`，最多提交其中 20 个文件。节点程序把结果摘要与结果文件默认提交到源节点该任务的 `output/` 目录；任务摘要会脱敏工作区绝对路径。
- **插件提示词简报**：通用 work 单轮任务与工作流 flow 节点提示都在开头注入插件简报，内容包括统一术语、worker 角色/边界、当前执行节点的环境与资源配置摘要（允许/已验证动作、自检状态）、已发布工作流摘要（按调用方过滤，排除 explicit-only）、任务的工作流匹配提示、调度许可段落（`declared`/`inferred` 注入，`global` 不追加），以及“不探索、不先调用工具、未找到匹配工作流或本机不适合时首行 `CANNOT_COMPLETE: 原因` 并立即停止、不自行转发广播、不泄露凭据”的规则。简报由执行节点本机动态生成，不随任务邀请转发、不写入任务快照；源任务快照只携带任务结果与工作流匹配标志。
- **调度许可**：`schedulingGuidance` 取自执行节点 applied 配置，在任务开始时固定一次，作用于该节点所有任务；单轮任务与全部 flow 节点提示都注入同一档位，`declared` 档还以指令约束子代理同样遵守。`declared`：只使用当前任务随附或工作流声明的资源、任务文件与系统公开运行资源，不检索记忆、其他 session、其他项目或用户目录；`inferred`（默认）：关注当前任务，确有需要可自判是否查找其他资源；`global`：不追加该段提示，现有规则保留，不扩大权限。调度许可只是 worker 提示，不改变文件、网络、工具或 session 权限，不参与授权或隔离，不构成技术保证；它不参与启动自检或就绪判断。
- **策略复核边界**：任务开始前（单轮）与每个 flow 节点/新 session 开始前，执行器复核当前生效策略与工作流绑定：执行许可、节点就绪、绑定复核（绑定 ID 必须仍是当前同名生效发布项；归档、改名、同名复用、调用范围收紧、引用资源缺失、修订回退都在边界失败）、工作模式收紧（`workflow-strict`/`workflow-auto` 对无名称任务）。当前 Agent 回合不被追溯中断；复核失败任务终止（`WORK_POLICY_REVOKED` / `WORKFLOW_BINDING_INVALID`），不换对象、不回退。管理员可在任意非终态取消任务。
- **提示词预算**：任务标题最多 200 字，描述最多 20000 字且在 worker 提示中完整保留；默认 `maxPromptChars` 为 48000，超出时保留简报头与尾部关键规则，只截中间内容。fast fit 调用的载荷上限单独为标题 500、描述 20000，仅用于本机适配判断。
- 接收的远端任务执行在 `remote/<源节点ID>/<任务ID>/`，结构相同，重启后可读。
- 插件启用后等待 `workspaceRegistry` 服务就绪，再在 DSH 数据目录的 `dsh-dev-worker-mesh/workspace/` 查找或创建标题为 `DWMWorkspace` 的工作区，并把 mesh 任务会话归组到其下。已存在同目录的 `DWMWorkspace` 时复用（优先保留已归组会话的），并清理该目录下其余会话为空的重复项。归组只影响侧栏分组，任务实际 cwd 仍是每任务的任务工作区；不设置全局默认工作区、不修改既有工作区；归组失败只记录警告，不阻断任务。
- 任务工作区是目录级分离，不是安全沙箱：worker 具备节点用户的文件与命令权限（见“安全边界”）。

## 资源、权限、模型与工作区

节点配置保存在节点运行目录的 `configuration.json`。期望配置（desired）与生效配置（applied）分开：保存草稿不改变运行中的服务；检查绑定候选修订，应用只在检查仍有效时发生；换端口失败会恢复原配置。

- **工作与权限**：`workMode`（默认 `resource`）、`allowForward`（默认 true）、`allowExecute`（默认 true）、`schedulingGuidance`（默认 `inferred`）随节点配置保存、自检与应用往返，写在 desired/applied 两层；新字段缺失时按默认值归一。这些字段不产生新的自检项，调度许可不参与启动自检或就绪判断。
- **模型**：默认继承 DSH 默认模型，也可固定绑定；固定模型不可用时只借用 DSH 默认模型做诊断，不替换执行绑定；没有可访问模型时节点不进入可接任务状态。工作流/简报/适配推断沿用同一已生效模型配置。
- **工作区**：配置任务工作区根目录。
- **资源**：支持本机文件夹、Git、SVN、禅道四类；每个资源声明动作上限（读取、修改工作区、本地提交、推送分支、提出变更、合并变更、部署、修改工作事项）。上限由用户在节点配置中设定；工作流的权限申请与节点资源上限求交时只收窄、不放宽。这是请求求交与自检语义，不是执行层强制白名单，与决定“哪些源节点可调用工作流”的调用范围是两套独立机制。
- **凭据**：资源凭据只保存在 DSH 凭据服务；任务快照只携带仓库地址，不含凭据。适配推断与 worker 简报摘要都不含凭据、凭据引用、口令或网络地址。
- **自检**：节点自检通过后才进入可接任务状态。资源上限声明的可验证写入动作在本机文件夹、Git、SVN 中经用户明确确认后做真实写入验证，随后尽力回滚清理；未经验证的写入动作不记为已验证能力。

## 可选工作流与 flow 执行

**工作流定义**：名称、说明、资源范围、权限申请、调用范围与可选的极简节点树（flow），没有脚本或条件执行模板。草稿可随时保存，编辑形成新修订；发布版本不可变，任务只使用已发布版本。节点内未归档的已发布工作流名称唯一：草稿可以重名，发布重名被拒绝（409），归档释放名称；不同节点之间可以同名。

**调用范围**：`access = {scope, nodeIds}`，scope 为 `public`（任意源节点）、`owner`（仅本节点，默认，无其他豁免——其他节点发起的任务即使目标是本节点也不能按 owner 范围调用）、`explicit`（任务明确按名称请求时可用）、`nodes`（仅名单内源节点，名单只保留合法 UUID 并去重）。调用方是任务的源节点；显式指定名称不能绕过节点名单。范围随发布修订生效，编辑草稿不改变已发布修订。`explicit` 范围的工作流不进入自动推断候选，也不进入模型/worker 能力摘要。

**按名称请求与绑定**：任务只保存要求的工作流名称；执行节点按名称精确匹配本机已发布工作流并绑定其本地 ID 与修订（资源、flow、权限快照取自绑定的发布修订）。工作流没有跨节点 ID，没有全局能力目录或除直连发现外的自动目录；同名工作流在不同节点各自独立。绑定在执行前与每个流程节点边界复核：绑定 ID 必须仍是当前同名生效发布项，否则任务失败，不换对象。执行内容使用绑定修订的快照，当前调用范围与节点权限按现行生效值判断。

**flow 结构**：`{name, task, outcomes:[{label, next, newSession}]}`；`next` 为下一节点或 null（结束），可递归嵌套。

**执行**：按名称请求工作流的任务归一为通用 work 任务；资源快照只含工作流选中且仍存在于执行节点生效配置中的资源，已发布 flow 随绑定进入任务快照，提交任务的描述作为启动节点附加输入。执行统一走节点的通用 DSH Agent 执行器，提示词同样注入插件简报。

- 首节点新开 session；每个节点给 AI 提供仅对该 Agent 可见的 `dev_worker_workflow_next(conclusion)` 工具，只按当前节点结论 label 匹配，第一次有效选择被固定，无效或重复选择不推进。
- 选择的结论没有下一节点、或模型没有有效选择时任务自然结束，最后节点的回复作为任务摘要；业务上的“失败”只是普通结论。
- 结论未勾选独立新 session 时在同一 session 用 followup 继续并保留历史；勾选时等旧 session 结束并释放后新开 session（同任务工作区、模型与 preset），新 session 只收到下一节点任务和触发它的结论名；跨节点信息通过同一任务工作区的文件传递。
- 整链共享任务 `expiresAt`；技术错误与超时保持原失败语义，不触发结论，也不自动重试、补选或追问。
- 不是独立的工作流运行引擎：不支持并行、汇合、循环、快照版本管理、自动摘要与运行中重试。

## 任务中心与入口

- **DSH 面板**：顶层“任务”“工作流”“节点配置”三个页签，默认打开“任务”页。任务页按状态分面与搜索查看任务，右上角“＋ 提交任务”按需展开名称/描述表单，另有目标节点 ID 与工作流名称两个可选字段，留空不影响正常提交。任务详情显示目标节点、要求的工作流名称与实际绑定的工作流（名称、修订、执行节点）。“节点配置”页的“工作与权限”区配置工作模式、调度许可、允许转发与允许执行；“工作流”页签的“调用范围”区配置工作流范围与节点名单。
- **工作流页发起任务**：已发布工作流详情中的发起任务面板自动携带本机节点 ID 作为目标与该工作流的发布名称，不发送工作流 ID。
- **网页**：同一单端口提供 `/`、`/tasks`、`/tasks/:id` 任务中心单页（深链、轮询、状态筛选、搜索、主从详情、文件下载），发布表单同样支持可选的目标节点 ID 与工作流名称，也可只填标题和描述发布新任务。
- **工作流匹配展示**：统一 TaskCenter 读模型输出 `workflowMatched`（true / false / null 未评估）、`matchedWorkflowName` 与可选 `workflowMatchLabel`（三态搜索可检索名称），以及可选的 `targetNodeId`、`requestedWorkflowName` 与 `selectedWorkflow`；网页与 DSH 任务列表和详情都显示：true → “工作流匹配”徽标（有名称时 title 与详情展示匹配工作流名），false → 低强调“未匹配工作流”，null → 不显示。该标志只用于提示、搜索与展示；本机执行还是广播由工作模式、任务目标与工作流名称等规则决定。
- **任务读接口**：`GET /api/tasks`、`GET /api/tasks/:id`、`GET /api/tasks/:id/files/:key`；流式下载，支持 Range，不暴露磁盘路径。
- **人工节点任务接口**：`/api/node-tasks` 与 `/api/node-tasks/:taskId`，列表、详情、发布与文件上传。
- **DSH 工具**：`dev_worker_task_submit`（只需 `title` 与 `description`，可选 `targetNodeId`、`workflowName`、`selectionMs`、`taskDeadlineMs`）、`dev_worker_task_status`（按任务 UUID 查看）、`dev_worker_peer_add`（发起关联）。插件同时注册一个说明用法的 Skill。
- **QQ/IM 网关**：识别“发起一次 dev-worker 探测”并创建探针任务；“查询任务 <UUID>”查询任务。
- **访问策略**：设置网页访问口令后，人工页面、任务 API、详情与文件下载需要登录；未设置时公开。仅本机直接回环访问免口令（带转发头、不同 Host 或跨站 Origin 的请求不豁免）；人工访问口令与节点凭据互不通用。

## 安全边界

- **节点协议鉴权、无传输加密**：`identity`/`offers` 使用关联凭据，`peers/join` 使用互联口令，accept 使用邀请临时凭据，文件/详情/结果使用 attempt 凭据；缺失或无效返回 401，过期或终态返回 403。临时凭据明文不进入任务视图、任务目录或日志。协议不提供传输加密，只在可信局域网或 VPN 内使用。节点协议版本为 4，版本不一致的邀请直接被拒绝。
- **worker 权限**：通用任务与工作流任务使用同一执行器，在节点本机无人值守运行，使用 danger-full-access 且无审批，等价于节点用户的文件与命令权限。当前没有强制动作白名单，只以执行提示约束不 push、不创建 MR、不合并、不部署、不修改节点配置或全局设置。这不是强沙箱。
- **策略与范围不是对恶意节点的防御**：工作模式、允许转发/执行、调用范围、调度许可与资源动作上限由节点程序在接取、授予与执行边界检查，对遵守协议的节点生效；源节点无法验证远端节点是否真的遵守，恶意节点可以绕过这些检查。权限矩阵与自检是检查信息：工作流的权限求交与自检用于检查、发布与授权快照，不约束执行器的实际动作；调度许可只是 worker 提示，不改变文件、网络、工具或 session 权限，不参与授权或隔离，不能声称技术保证。
- **适配推断数据边界**：适配器由插件直接调用 DSH `llm.stream`，不创建 Agent 会话、不传 tools，单轮请求；只传任务与 `localCapabilityContext()` 的安全摘要。该摘要来自生效配置，按调用方过滤工作流（排除 explicit-only），不含 secret、token、凭据引用、访问口令或 IP/网络地址，且不落任务快照或随 offer 转发。
- **发现与屏蔽的诚实边界**：发现交换复用关联凭据鉴权与 access-policy 的调用方范围判断，共享节点基本信息（nodeId、名称、描述、baseUrl、协议版本）与对当前调用方可见的已发布工作流摘要；工作流摘要不含工作流 ID、资源、权限、flow、调用范围名单、凭据或额外网络地址，不共享本地 observed 网卡地址/hostname，也不含草稿/归档工作流；没有全局能力目录或跨节点工作流 ID。入站屏蔽只拦截 `/api/node/v1/*`，命中返回 403 `NODE_BLOCKED`；不删除已有 peer、凭据或关联，不影响人工页面与 `/api/node-tasks`，也不阻止本机主动访问对方。IP 只匹配 socket 直接来源地址，绝不读 `X-Forwarded-For`/`Forwarded`/`X-Real-IP`，不支持 CIDR/域名/端口，反向代理/NAT 下可能误伤或失效；节点 ID 屏蔽依靠有效关联凭据反查或有效互联口令下声明身份，仍不是对恶意节点的技术防御（换 IP/ID 或持有效凭据者）。
- **当前明确不做**：节点自动发现（含局域网设备自动发现）、按节点名称查找节点、节点通信传输加密、多跳结果/文件中继、中间节点拆任务或权限提升、全局能力目录、跨节点工作流编号或除直连发现外的自动目录、每任务独立端口、工作流并行/汇合/循环、内置协作网络拓扑探测/结果聚合。

## 数据目录

```text
<DSH 数据目录>/dsh-dev-worker-mesh/
  node/                              节点运行数据
    node.json                        节点身份与路由时间默认配置
    peers/                           已关联节点记录（含发现信息 discovery 与 discoveryError）
    blocks.json                      入站屏蔽条目（精确 IP / 节点 ID）
    seen-offers.json                 收到的任务邀请去重记录（按 expiresAt 过期）
    configuration.json               节点与工作流配置（期望/生效/检查记录）
    tasks/<任务UUID>/                task.json、state.json、input/、output/、workspace/、tmp/
    remote/<源节点ID>/<任务ID>/      接收的远端任务副本
  workspace/                         DWMWorkspace 工作区
```

访问口令、互联口令、关联凭据与资源凭据都保存在 DSH 凭据服务，不写入上述文件，也不进入仓库。

## 验证

```bash
npm test
```

自动化测试覆盖任务中心读模型与网页/面板鉴权、工作流匹配标志三态、目标/要求名称/实际绑定投影，通用任务适配推断与工作流标志传播，固定广播与路由历史，遴选与统一过期，多跳邀请，唯一授予，凭据生命周期，flow 定义归一化与结论推进，节点配置与自检、策略字段与调用范围、资源真实写入验证，DWMWorkspace 归组。任务定向与节点策略见 `test/task-targeting.test.mjs`（名称/目标定向、工作模式、许可开关、策略边界复核、诊断拒绝）；工作流绑定与复核见 `test/workflow-binding.test.mjs`；访问范围、枚举归一与同名查询见 `test/access-policy.test.mjs`；节点策略字段、工作流 access 与名称唯一性见 `test/node-configuration.test.mjs`。轻量适配推断与简报由 `test/fit-assessor.test.mjs`、`test/dsh-work-runner.test.mjs`、`test/flow-work-runner.test.mjs` 覆盖，其中用假 LLM 流验证单轮无工具调用、解析与失败处理，不依赖真实模型。路由端到端与边界见 `test/node-network.test.mjs` 与 `test/work-routing.test.mjs`，任务中心与网页/面板契约见 `test/task-center.test.mjs`、`test/web-task-center.test.mjs`、`test/client-panel.test.mjs`。直连节点发现（关联/testPeer 双向交换、identity/discovery 摘要与调用方过滤、RPC 契约）见 `test/node-discovery.test.mjs`；入站屏蔽（增删与持久化、IP 归一与 IPv4-mapped 等价、节点 ID 可信判定、403 `NODE_BLOCKED` 覆盖范围、人工页面不拦）见 `test/node-block.test.mjs`。容器级测试床位于 `testbed/podman/`，需要 Podman；其迁移若未实际运行，不得视为已验证。
