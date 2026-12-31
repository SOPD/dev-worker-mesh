# dev-worker-mesh SPEC

本文档是 dev-worker-mesh（dsh-dev-worker-mesh 插件）的当前生效规格，由总体设计、需求与场景故事、测试用例三部分组成。只描述当前生效的系统，不写历史实现、迁移说明或过程记录。

## 总体设计

定位与取舍：本系统以“资源 + 执行器 = 完成任务”为核心理念，节点是以团队为单位的信任域；资源与 DSH Agent 执行器在节点本地结合，任务由源节点发起、候选节点评估、唯一授予，结果回写源节点。系统不内置独立的负载均衡模块：负载均衡可以由源节点或会话 AI 基于节点发现、任务历史与会话上下文自然形成，节点状态接入后可进一步增强。可信域内以工作流任务要求与 AI 自检约束交付；确定性硬门控、脚本校验和用户/组织身份层属于可选演进方向，不描述为当前已实现能力。

### 目标与系统定位

- 一个节点只运行一个 `NodeService`，只监听一个端口，只使用一个节点工作目录。
- 一个任务对应一个 UUID 目录；任务记录、工作区、输入和输出文件都放在该目录下。
- 用户入口可以来自 DSH 会话、QQ/IM 网关或节点任务网页；所有入口共用同一任务服务。
- 源节点是唯一用户入口、任务写者和结果接收者：任务结果默认且只提交到源节点该任务的任务文件夹（`tasks/<taskUUID>/output/`）。任务邀请可以沿动态直连关系多跳转发，但接受、授予、结果和文件必须直连源节点；接收节点保存的是该任务的执行副本（`origin: remote`），不成为新的路由源。
- 源节点不做 AI 任务拆解；需要拆分时由用户或交互层会话 AI 生成多个独立任务。
- DSH 是宿主与模型访问适配器：节点核心不依赖 DSH API、QQ 网关或浏览器；DSH 插件负责启动节点服务、注册节点工具/Skill 与提供模型访问；节点通过 DSH Agent（standard preset）执行缺省通用任务；适配推断由插件直接调用 DSH LLM 服务的一次单轮、无工具请求完成，不创建 Agent 会话。

### 节点目录与任务模型

```text
<nodeRoot>/
  node.json
  peers/
  seen-offers.json
  blocks.json
  tasks/<taskUUID>/
    task.json
    state.json
    input/
    output/
    workspace/
    tmp/
  remote/<sourceNodeId>/<taskId>/
    task.json
    state.json
    input/
    output/
    workspace/
    tmp/
```

- 任务 ID 使用 UUID，避免名称冲突和路径穿越。
- `input/`、`output/` 是任务文件交换区；`output/` 是结果提交目录，用户页面只展示清单中声明的文件。
- `workspace/` 是执行区域，`tmp/` 用于流式上传临时文件；上传完成后原子移动到目标目录；下载支持 HEAD、GET 和 Range。
- 节点间文件只经源节点任务接口传输，不经过中间节点。
- `remote/` 保存接收节点执行的任务副本；它的 `task.json`/`state.json` 由接收节点写入并进入任务中心，重启时重新加载；源节点看不到该副本的目录。
- 先落盘再执行；交付与任务状态独立，交付失败不回滚任务成功状态。

### 术语与路由模型

- **协作网络**：由已关联节点通过节点关联互联构成的去中心化网络；既指 worker 节点互联的网络机制，也指参与互联的节点所构成的实体。
- **节点**：一个具有独立 `nodeId` 的插件实例，经节点关联加入协作网络。**关联节点**：已交换并保存关联凭据的直接邻居。
- **源节点**：用户提交任务、保存该任务的任务文件夹并接收结果的唯一节点。
- **任务邀请（offer）**：请节点评估是否接受任务的协议消息；收到邀请不等于执行。
- **候选**：收到有效任务邀请、可以评估是否接受的已关联节点。**执行节点 / 获授节点**：被源节点唯一授予执行权的节点。**中间节点**：收到邀请但本机不适合执行、只按规则继续转发的节点。
- **传播过滤器（`seenNodes`）**：随邀请包装逐跳传递的已覆盖节点集合，包含已选择直接投递或已处理该邀请的节点，含源节点、转发节点与直接收件目标。它是压缩的发送优化，不证明对方已收到；直接收件节点不能因自己出现在过滤器中而跳过处理。
- **广播目标**：当前全部关联节点（有 `baseUrl`）减去传播过滤器判定的已覆盖节点；不按 `online=false` 排除，没有最大跳数。过滤器有假阳性，发送失败或误判都可能使其他分支少一次投递尝试，不保证所有可达节点都收到邀请。
- **广播**：源节点确认本机无法完成后，向全部广播目标并发发送同一任务邀请；最终仍只由一个获授节点执行，不是所有目标都执行，也不在中间节点汇合结果。
- **提交结果**：任务完成后的结果提交。默认且当前唯一的去向是任务源节点：结果摘要与结果文件直接写入源节点该任务的任务文件夹（`output/`），不经过中间节点，也不需要选择接收节点。
- **本机适配推断**：不调用工具、不做探索，只依据任务与本机生效环境、资源、已发布可用工作流判断 `local`（本机执行）或 `forward`（广播邀请）；适用于 `resource` 工作模式与候选接取判断，指定名称且本机唯一可用时不经过推断。
- **工作流匹配**：本机存在与任务目标匹配的已发布可用工作流；`workflowMatched` 作为提示与展示标志记录，本机执行还是广播由工作模式、任务目标与工作流名称等规则决定。
- **任务定向**：任务可携带的可选 `targetNodeId`（目标节点 ID，UUID）与 `workflowName`（已发布工作流的精确名称）；任务没有跨节点的工作流编号，没有全局能力目录或除直连发现外的自动目录，任务绑定仍只用工作流精确名称。
- **工作流绑定**：任务在某节点执行时记录该节点本地已发布工作流的 ID、名称与修订（`selectedWorkflow`）；任务本身只保存要求名称。节点内未归档的已发布工作流名称唯一，不同节点可以同名。
- **工作模式（workMode）**：节点对未指定名称任务的处理方式：`resource`（按资源适配推断，默认）、`workflow-auto`（只能从获准且匹配的工作流中选择并绑定）、`workflow-strict`（不本机执行无名称任务）。
- **工作流调用范围（access）**：哪些源节点可以调用某工作流：`public` / `owner` / `explicit` / `nodes`；调用方是任务的源节点；默认 `owner`；范围随发布修订生效。
- **调度许可（schedulingGuidance）**：写在节点生效配置、作用于该节点所有任务的 worker 提示档位：`declared`（仅声明）/ `inferred`（自动推断，默认）/ `global`（全局）；只改变 worker 提示，不改变访问权限。
- **允许转发 / 允许执行（allowForward / allowExecute）**：节点策略开关，默认都开启；allowForward 只限制把别人的邀请转发给本节点关联节点，allowExecute 限制本节点的一切本地工作（包括源节点自己的本机执行）；发起自己的任务不受两者限制。
- **直连节点发现（peer discovery）**：关联成功后双方交换节点基本信息（nodeId、名称、描述、baseUrl、协议版本）与对当前调用方可见的已发布工作流摘要（name、description、revision、selfChecked、taskPromptTemplate；taskPromptTemplate 为该工作流发布冻结的任务提示词模板，未配置为 null，只辅助对端发起表单展示输入项并组装任务描述，不参与执行），缓存在对端的发现信息（`peer.discovery`）中，可在面板节点互联区查看并刷新；没有全局能力目录、跨节点工作流 ID 或除直连关联外的自动发现，任务仍按工作流名称绑定。
- **入站屏蔽（blocks）**：节点按精确 IP 或节点 ID 拦截入站节点协议请求，持久化在 `blocks.json`；只拦截 `/api/node/v1/*`，不删除已有节点关联或凭据，不影响人工页面，也不阻止本机主动访问对方。

### 单端口 HTTP 服务与访问策略

人工/节点共用的一个 HTTP 端口，路由分为四组：

- 任务中心页面：`/`、`/tasks`、`/tasks/:taskId`（任务号是 UUID），操作员设置页 `/settings`；
- 任务读接口：`GET /api/tasks`、`GET /api/tasks/:taskId`、`GET /api/tasks/:taskId/files/:key`；
- 人工节点任务接口：`/api/node-tasks`、`/api/node-tasks/:taskId`、文件上传；已知工作流目录 `GET /api/workflow-catalog`（人工鉴权，返回本机可见与已关联节点发现摘要中的已发布工作流）；
- 节点协议：`/api/node/v1/identity`、`/api/node/v1/discovery`、`/peers/join`、`/offers`、`/accept`、`/result`、任务文件和产物接口。

`TaskCenter` 是节点任务的统一只读投影：归一类型、状态组、入口、时间、摘要、错误、结果、文件清单与 `selfChecked`；网页端与 DSH 面板使用同一读契约。前端只接收投影后的字段，不接收工作区绝对路径、任务内部上传地址、原始入口载荷或凭据；列表与详情分离，详情按需读取，文件由受信清单定位后流式返回。

访问策略：

- 客户端访问口令统一且可选：设置口令后，人工页面、统一任务 API、详情和文件下载需要登录；未设置口令时公开访问。
- 直接本机环回请求统一免访问口令：判定只看 socket 直连来源是否为环回、`Host` 与 `Origin` 是否都是本机地址，出现 `X-Forwarded-For`/`Forwarded`/`X-Real-IP` 任一转发头即不豁免。同一判定同时用于人工页面、任务 API 与操作员 API（`/api/settings/*`）；非环回来源访问操作员 API 必须带有效网页会话或 Bearer 访问口令，操作员写请求还要求同源（跨站返回 403 `ORIGIN_REJECTED`）。免口令只是本机直连不必再输口令，不改变同源要求，也不是外部或带转发头请求可用的通道。
- 节点协议与统一人工接口的访问控制分离：节点协议使用节点互联口令、节点关联凭据和任务临时凭据，不提供传输加密，按可信局域网或 VPN 处理；人工网页访问口令不能访问节点协议。
- 入站屏蔽只作用于节点协议路由 `/api/node/v1/*`（命中返回 403 `NODE_BLOCKED`），人工页面与 `/api/node-tasks` 不受影响；见“直连节点发现与入站屏蔽”。

### 任务类型与执行路由

- **通用 work 任务（缺省）**：提交只需要标题和描述，可选 `targetNodeId`（目标节点 ID）与 `workflowName`（已发布工作流的精确名称），不要求 mode、任务类型或执行模板。任务创建时把源节点配置中的 Git 仓库地址（name、kind、locator，不含凭据）快照进 `work.resources`；接收节点执行时再合并自己节点配置的 Git 仓库。节点用宿主 DSH 的 `ctx.agents.create` + `standard` preset 在任务 `workspace/` 下执行；执行器明确返回 `CANNOT_COMPLETE` 时抛 `WORK_CANNOT_HANDLE`，本机没有执行器时为 `WORK_RUNNER_UNAVAILABLE`，任务按失败终止并汇报，不自动转发。完成后收集 `deliverables/` 中最多 20 个文件作为产物，节点程序把结果摘要与结果文件提交到源节点该任务的 `output/` 目录；摘要移除工作区绝对路径。
- **插件简报与工作流匹配标志**：worker 单轮任务和 flow 节点提示都注入同一份插件简报，含统一术语、worker 角色、执行节点本机环境/资源/已发布可用工作流摘要（按调用方过滤，排除 explicit-only）、任务的匹配提示、调度许可段落（`declared`/`inferred` 注入，`global` 不追加），以及不探索、不先调用工具、未匹配时首行 `CANNOT_COMPLETE: 原因` 立即停止、不自行转发广播、不泄露凭据的规则。本机环境摘要由执行节点自己的 `NodeConfiguration.localCapabilityContext()` 从 applied 配置生成，不含凭据、凭据引用、口令或网络地址，不写入任务快照、不随 offer 转发。调度许可在任务开始时取自执行节点 applied 配置并固定一次，单轮与全部 flow 节点提示使用同一档位，`declared` 档以指令约束子代理同样遵守；它只是 worker 提示，不改变文件、网络、工具或 session 权限，不参与授权或隔离，不构成技术保证。
- **本机优先、工作模式与固定广播**：无目标任务按以下顺序判断。有 `workflowName` 时按保存后的名称精确匹配本机已发布工作流，本机唯一可用且允许执行（执行许可开启、监听实际运行、执行器可用、工作流引用资源完整、调用范围允许等真实执行条件）时绑定本机工作流直接执行，不做适配推断、不广播；名称不存在或不唯一时不猜测，转由网络处理。无名称时按工作模式：`resource` 先注入并调用一次轻量适配推断（输入任务标题/描述与本机能力摘要，工作流按调用方过滤并排除 explicit-only），只有推断 `local` 才启动本机 worker，`forward` 才按固定目标规则广播邀请；`workflow-auto` 只能从调用源节点获准、排除 explicit-only 且经推断匹配的工作流中选择并绑定，匹配不到或无候选时广播，不回退通用 work；`workflow-strict` 的源节点不本机执行无名称任务，目标为本机时直接失败，否则广播。执行许可关闭或节点实际不能执行（监听未运行、执行器不可用等真实运行状态）时广播（源节点发起自己的任务不受限制），目标为本机时失败。自检与否不参与本机优先与接取判断。推断错误、超时或输出非法时源任务以 `FIT_ASSESSMENT_FAILED` 失败，不广播。收到 work offer 的节点同样先按本机策略与工作模式判断：能接才直连源节点接受，不能接才按允许转发继续转发；两者都不允许时向源节点发送诊断性拒绝，不写任务状态。任务记录 `workflowMatched`（local 或绑定工作流的任务为 true，forward 暂为 false）、`matchedWorkflowId/matchedWorkflowName`；候选接受时回传自己本机的推断标志，源任务在授予后采用获授候选的结果，远端任务副本只使用候选自己的本机结果。该标志只用于提示/展示；本机执行还是广播由工作模式、任务目标与工作流名称等规则决定。
- **兼容验证任务**：内置 `probe` 不调用 AI 或外部命令，直接返回文本；`file-echo` 闭环验证输入下载、校验、产物上传和清单核对。两者仅作节点连通性/文件验证，不是普通任务的前置，也不做适配推断，工作流匹配标志缺省未知。
- **可选高级工作流**：工作流是可选的高级可复用定义，包含名称、说明、资源范围、权限申请、调用范围、可选的极简节点树（flow）与可选的任务提示词模板（只辅助发起任务组装描述），没有脚本或条件执行模板。flow 节点为 `{name, task, outcomes:[{label, next, newSession}]}`，`next` 为下一节点或 null（结束），可递归嵌套；无 flow 的工作流仍按单轮通用 work 任务执行。节点内未归档的已发布工作流名称唯一：草稿可以重名，发布重名被拒绝，归档释放名称；不同节点之间可以同名。调用范围为 `public` / `owner`（默认）/ `explicit` / `nodes`，调用方是任务的源节点；显式指定名称不能绕过节点名单；`explicit` 范围的工作流不进入自动推断候选，也不进入模型/worker 能力摘要；范围随发布修订生效。按名称请求工作流的任务归一为通用 `work` 任务：任务只保存要求名称，执行节点按名称精确匹配本机已发布工作流并绑定其本地 ID 与修订，资源快照只含工作流选中且仍存在于执行节点生效配置中的资源，已发布 flow 随绑定进入任务快照，任务仍是一条普通 NodeService 任务，不新开流程实体或步骤状态机；提交任务的 description 作为启动节点附加输入；执行统一走节点通用 DSH Agent work 执行器。工作流任务可由任意持有同名已发布工作流且调用范围允许的关联节点执行；工作流没有跨节点 ID，没有全局能力目录或除直连发现外的自动目录。
- **工作流节点流程执行**：首节点新开 session；每个节点给 AI 提供仅对该 Agent 可见的 `dev_worker_workflow_next(conclusion)` 工具，仅按当前节点 outcomes 的 label 匹配并固定第一次有效选择，无效/重复选择不推进；运行器在当前 Agent 轮次与全部子代理结束后才处理选择。选择的结论无 next 或模型没有有效选择时任务自然结束，最后节点回复作为任务 summary，业务“失败”只是普通结论；技术错误与超时保持原失败语义，不触发结论，不自动重试/补选/追问。结论 `newSession=false` 时在同一 session 用下一条用户要求 followup 继续并保留历史；`newSession=true` 时等旧 session 完全结束并释放后新开 session（同任务工作区、模型、standard preset、danger-full-access、DWMWorkspace 归组），新 session 只收到下一节点任务和触发它的结论名，不带旧对话或上一节点回复，跨节点信息通过同一任务工作区的文件传递。整链共享任务 deadline，失败/超时/取消语义沿用原执行器；不是独立工作流运行引擎，不支持并行/汇合/循环、快照版本管理、自动摘要与运行中重试。任务记录携带 `selfChecked`：提交时所选已发布工作流修订存在有效且通过的自检时为 true；自检未执行、未通过或检查失效时任务仍可发起，但不携带已验证动作授权（`admittedPermissions` 为空）且 `selfChecked=false`。

### 任务状态机与凭据生命周期

任务对外状态：

```text
queued -> dispatching -> running -> succeeded
                              \-> failed
任意非终态 -> cancelled
```

网络尝试状态：

```text
offered -> granted -> result_received -> done | failed
          \-> expired / conflict
```

- 同一任务同一时间只允许一个授予；并发接受由源节点同步选择。
- 已授予节点直接提交结果：结果摘要与结果文件默认且只提交到源节点该任务的任务文件夹（`output/`），不经过中间节点，也不需要选择接收节点。源节点先确认文件清单，再标记成功。重复结果按当前尝试幂等处理，其他节点不能提交结果。
- offer 临时凭据、授予响应只向获授节点签发的 attempt 凭据（覆盖输入下载、产物上传和结果提交）、邀请接受与执行截止统一只在 `expiresAt` 前有效；`expiresAt = createdAt + taskDeadlineMs`，在创建时固化到任务 spec，授予响应和 offer 都携带同一截止时间。到达或超过 `expiresAt` 后新邀请/凭据请求一律拒绝，已授予任务以 `EXECUTION_TIMEOUT` 失败；源节点在每次请求时复核。没有独立的 offer 有效期、attempt deadline 或最大跳数。
- 任务临时凭据明文不进入任务视图、任务目录、日志或普通状态接口。
- 任务记录携带布尔属性 `selfChecked`，并进入任务读模型、列表、详情、任务邀请与接收节点的任务副本：工作流任务表示提交时所选已发布工作流修订是否存在有效且通过的自检；普通任务表示本节点当前生效配置的自检是否完成且通过。`selfChecked` 只用于展示、对外节点信息与调度偏好，不构成保存、发布、接单或执行的门槛。
- 默认不自动重试获授后失败的任务；由用户或会话 AI 决定是否创建新任务。

### 动态节点与邀请转发

节点记录包含 `nodeId`、地址、来源、首次连接时间、最近连接时间、最近尝试时间、在线状态、最近错误，以及发现信息（`discovery`）与发现错误（`discoveryError`）。手工配置和任务授予时建立的直连保存为同一种记录；节点关联凭据按方向保存在 DSH 凭据服务中，不写入节点关联 JSON、配置、任务记录或日志；`peersView` 原样透出 `discovery` 与 `discoveryError`，不含任何凭据。

- 节点互联口令只用于发起关联：一方输入对方地址和互联口令后，双方交换独立关联凭据并保存对方，另一方向无需重复发起。
- 关联成功后（`addPeer`）双方做一次双向发现交换：`GET /api/node/v1/identity`（关联凭据鉴权）响应在 `nodeId`/`baseUrl`/`protocolVersion` 基础上增加扁平字段 `name`、`description`、`workflows`、`generatedAt`；`POST /api/node/v1/discovery`（关联凭据鉴权）请求 `{protocolVersion, discovery}`、响应 `{ok:true, protocolVersion, nodeId, discovery}`，接收方校验 `discovery.nodeId` 等于认证来源节点、`protocolVersion=5`，保存到 `peer.discovery` 并返回本节点对调用方过滤后的 discovery，发起方也保存对端返回的 discovery。`testPeer` 成功后也刷新 `peer.discovery`；`reconnectPeers` 复用 `testPeer`，重启后自动刷新。交换失败只记录 `peer.discoveryError`，不让已建立的关联失败。`workflows` 是当前节点未归档、已发布、且对认证调用方允许（调用方 = 对端 nodeId，显式调用语义）的工作流摘要，字段为 `{name, description, revision, selfChecked, taskPromptTemplate}`（taskPromptTemplate 为该工作流发布冻结的任务提示词模板，未配置为 null，仍受调用方范围过滤，只用于远端发起表单展示输入项并组装任务描述），不含工作流 ID、资源、权限、flow、调用范围名单、凭据或额外网络地址，也不共享本地 observed 网卡地址/hostname；范围判断复用 access-policy 的调用方范围判断：`owner` 对远端不可见、`explicit` 在发现列表按显式调用可见、`nodes` 仅名单内、`public` 可见，草稿/归档不可见；节点名称/描述取 applied 配置。`peer.discovery` 存储形状为 `{nodeId, name, description, baseUrl, protocolVersion, workflows, generatedAt, fetchedAt}`。RPC：`nodePeers.discover {nodeId} -> {peer}`（失败时 RPC 抛错，`peer.discoveryError` 已记录）；`nodePeers.list` 保持现有 `{peers}` 且 peer 带 `discovery`/`discoveryError`。面板节点互联区可查看发现信息并“刷新信息”。
- 节点启动并完成监听后，尝试用已保存的关联凭据连接已保存节点；双方可以同时拨号，不要求固定发起方。
- 源节点向广播目标发送任务邀请，包装为 `{ seenNodes, offer }`，不再携带 `routeHistory`；offer 体携带任务的目标节点与工作流名称要求（如有）。`seenNodes` 包含源节点自身和本轮确实取得出站凭据、将尝试发送的直接目标。节点数不超过 32 时使用去重排序的 `{kind:"ids",nodeIds}`；超过后使用 `{kind:"bloom",version:1,bits}`，版本 1 固定 16,384 位、4 个 SHA-256 位置，位图为 2048 字节并以 base64url 编码。布隆形式不扩容，加入新目标只置位。非法字段返回 400 `OFFER_SEEN_INVALID`；协议版本不一致的邀请直接被拒绝（当前 `PROTOCOL_VERSION=5`，关联节点需同一版本）。
- 收到邀请的节点校验来源、过期、`seenNodes` 与 `seenOffers`，不因自己出现在过滤器中而跳过处理；同一 `offerId` 在本节点只处理一次，`seenOffers` 以 `expiresAt` 过期。需要转发时把自己的 nodeId 加入过滤器，只向未被过滤器判定覆盖的直接关联节点转发；取得出站凭据后把本轮新目标写入过滤器再发送，缺少出站凭据的目标不写入并只记录警告。`online=false` 不作为排除条件。布隆过滤器没有假阴性但有假阳性，未覆盖节点可能被跳过；发送目标已在发送前声明为覆盖，直接发送失败也不撤回，因此不保证其他分支会补投。并发分支共同发送给尚未相互知晓的共同邻居不在消除范围内，接收端仍按 `offerId` 去重。
- 收到邀请的节点按当前生效策略与任务要求判断能否接取：`allowExecute` 关闭、监听未实际运行或执行器不可用等真实运行状态、目标不是本节点、指定名称但本机没有唯一可用的获准同名工作流、`workflow-strict` 收到无名称任务、`workflow-auto` 无获准候选或匹配不到时都不能接取；能接取才直连源节点接受，不能接取且 `allowForward` 允许时继续转发，两者都不允许时向源节点发送诊断性拒绝（只记录日志，不写任务状态）。广播后源节点不再参与候选、不再本机执行。自检状态不影响接取判断：未自检或自检未通过的节点仍可接受邀请并执行。
- 有目标的任务只由目标节点接取：非目标节点的 accept 被拒绝（`TARGET_MISMATCH`），目标可经多跳转发到达；目标不能执行时任务最终失败，不回退其他节点或源节点。任务要求工作流名称时，候选必须回传与要求名称一致的本地绑定（本地工作流 ID 与修订），否则不接受。多个远端候选仍唯一授予，按自检状态优先、最早到达选择（`selfChecked` 只是调度偏好提示，未自检的候选同样可获授，不构成接单或执行门槛）；该遴选规则不读取节点负载，不做内置均衡，是否按节点信息选择目标由源节点、用户或会话 AI 的调度判断决定。
- 候选节点必须直连源节点，只有连接成功并收到授予后才执行；中间节点不接触结果和产物。
- 任务 offer 携带任务 `selfChecked`；候选节点 POST accept 时除 `offerId`、`attemptId`、`nodeId`、`baseUrl`、`peerToken` 外自报自身当前自检完成状态 `selfChecked`，work 候选还回传自己本机推断的 `workflowMatched/matchedWorkflowId/matchedWorkflowName`。accept 请求超时跟随邀请剩余有效期（剩余时间加 5 秒余量），不会在等待授予时提前断开。
- 遴选时间 `selectionMs` 默认 30000ms（节点配置或任务覆盖，允许 0，最大 24 小时）；派发时 `selectionDeadline = min(派发时刻 + selectionMs, expiresAt)`。`selectionDeadline` 之前到达的 accept 全部排队，不提前授予；到点有候选时按 `selfChecked=true` 优先、否则最早到达唯一授予，其余返回 409 `ALREADY_GRANTED`。到点没有候选则继续等待；超过 `selectionDeadline` 且未到 `expiresAt` 时，第一个到达的有效 accept 立即获授，其后拒绝。到 `expiresAt` 仍未授予则废弃等待并以 `NO_CANDIDATE_CONNECTED` 失败。候选自报是偏好信息，不是源节点对候选的远端验证，也不是接单门槛，不提供传输加密或新的信任边界，授予仍唯一，失败不自动重试。
- 任务过期 `taskDeadlineMs` 默认 2 小时（最小 100ms），创建时固化 `expiresAt`；到期后邀请被丢弃、凭据失效、排队候选被拒绝、已授予任务失败。没有独立 offer 截止。源节点在最终接受和结果阶段再次校验，节点时钟误差不能使过期任务成功执行。
- 节点协议按路由分别校验：`identity`/`discovery`/`offers` 使用活跃的节点关联凭据，`peers/join` 使用节点互联口令，accept 与诊断性拒绝使用 offer 凭据，任务详情、文件和结果使用 attempt 凭据；人工网页访问口令不能访问节点协议。
- 入站屏蔽只拦截 `/api/node/v1/*`：命中返回 HTTP 403 JSON `{ok:false, error:{code:'NODE_BLOCKED', message:'当前来源已被本节点屏蔽。'}}`。IP 只取 `req.socket.remoteAddress`，绝不读 `x-forwarded-for`/`forwarded`/`x-real-ip`；人工页面和 `/api/node-tasks` 不拦。节点 ID 只能在两种可信情形下判断：关联凭据认证成功后得到的 nodeId；或 `peers/join` 通过互联口令验证后报文体里的 nodeId；`x-node-id` 头本身不可信。覆盖 identity、discovery、offers；accept/reject 在凭据有效后按报文体 nodeId 拦截；任务详情、文件和结果在 attempt 凭据验证后按 `auth.grantedNodeId` 拦截；相关 NodeService 核心方法也要防御性检查。不删除已有 peer、凭据或关联，也不改动出站 testPeer/discovery/广播行为。

### 节点配置与工作流配置

节点配置与工作流定义分属两个配置域。节点拥有身份、监听与访问、工作与权限策略（`workMode`、`allowForward`、`allowExecute`、`schedulingGuidance`）、执行模型、工作区根目录、资源以及每个资源的动作上限；工作流保存名称、说明、资源范围、动作申请、调用范围、可选 flow 节点树与可选任务提示词模板。任务固定发布修订、模型与资源绑定，不携带凭据；工作流绑定另携带 `selfChecked` 与动作授权快照。每个节点的配置由 `NodeConfiguration` 管理，路径为节点运行目录的 `configuration.json`；认证值只进入 DSH 凭据服务。

- **节点策略字段**：`workMode`（默认 `resource`）、`allowForward`（默认 true）、`allowExecute`（默认 true）、`schedulingGuidance`（默认 `inferred`）保存在节点 desired/applied 两层，随保存、自检、应用与读取往返，新字段缺失时按默认值归一；这些字段不产生新的自检项，调度许可不参与启动自检或就绪判断。
- **工作流调用范围**：`access = {scope, nodeIds}` 保存在工作流 draft/published 两层，随发布修订生效；`scope` 为 `public` / `owner`（默认）/ `explicit` / `nodes`，`nodes` 名单只保留合法 UUID 并去重。`owner` 无默认豁免；`explicit` 仅任务明确按名称请求时可用，且不能绕过 `nodes` 名单。范围与名单的收紧在绑定复核与接取判断时按现行生效值执行。

- 期望配置和生效配置分开保存。节点配置页只有一步「保存并生效」（全局主按钮）：`nodeConfiguration.confirm` 依次校验 `expectedRevision`（不符返回 `CONFIG_CONFLICT`）、做结构校验（不通过返回 `CONFIG_INVALID`）——两者都不改 desired、不动凭据——再原子写入随表单提交的资源登录凭据、保存 desired 并应用；应用回调真实失败（如端口无法监听）时回滚 applied、保留 desired 与已一致的凭据供操作员再点一次重试（无需重传凭据）。资源登录凭据随这一步的 `resourceSecrets: { resourceId: secret }` 一次提交（无单独保存/清除按钮与独立 RPC）：在改配置前先原子校验与写入，非对象、值非非空字符串、未知资源编号或给 `method=none` 传凭据返回 `RESOURCE_SECRETS_INVALID`，新资源、切换登录方式或旧凭据缺失却未带新凭据返回 `SECRET_REQUIRED`，任一项写失败回滚本轮已写凭据且不改 desired/applied/secretRevisions、不落盘；成功后才保存 desired 并 apply。清理：资源被移除、登录方式切到 `none` 或 `none` 资源遗留历史 secret 会删除凭据，token/basic 之间切换必须提交新凭据覆盖、切回旧方式旧凭据不复活，只有实际凭据变化才让 `secretRevisions[id]` 自增。对外不再提供 `nodeConfiguration.save` / `nodeConfiguration.apply` 与独立的 `nodeConfiguration.resourceSecret.set` / `remove` RPC，`saveDesired()` / `apply()` 内部方法只保留给 `/settings` 监听切换。
- 保存并生效不以自检为前置——未自检或自检有提示都能生效；检查记录按配置内容（去掉 revision 后的哈希）与凭据修订双维度识别新鲜度：任一资源的 `secretRevision` 与当前 `secretRevisions` 不一致时旧检查不再被当作当前检查（`nodeView().check`/`appliedCheck` 可能为 null，需保存后重新自检），`nodeView().check` 只对应当前 desired 内容，revision 级 `appliedCheck`、资源检查与工作流可用性语义不变；结构校验错误、已发布工作流名称冲突与应用真实失败仍会拦截，换端口失败会恢复原生效配置与原监听。
- 资源登录凭据的暴露面：`nodeView` 新增 `resourceSecrets: { [id]: { configured, revision } }`，只暴露每个资源是否已配置凭据及其修订、不含凭据值与 `credentialRef`；desired/applied 的 public 视图不再暴露 `credentialRef`；`normalizeNodeConfig` 只有 `basic` 保留 `username`，`token`/`none` 的用户名归一为空。确认 RPC 的审计只记录修订与 `resourceSecrets` 条数，不记录凭据值。Git 资源检查错误区分三种：登录方式为 `none` 却需要认证时提示仓库要求登录、本次未携带资源凭据并引导配置访问令牌或用户名与口令；有凭据但被拒时提示仓库拒绝了已保存的登录凭据或该身份不能读取；其他失败保留“Git 读取失败：”并脱敏首行；错误文本不含凭据（明文与 base64 变体替换为“[已隐藏凭据]”）。
- 工作流草稿可随时保存，编辑形成新修订；发布版本不可变，任务只使用已发布版本。节点内未归档的已发布工作流名称唯一：草稿可以重名，发布时名称已被其他未归档发布项占用则拒绝（`WORKFLOW_NAME_CONFLICT`，409），归档释放名称；不同节点之间可以同名。工作流自检是可选的、不是发布或执行前置：用户可以编辑后直接发布，界面在发布前自动保存当前草稿，无需先手动保存；未自检、自检未通过或检查失效的已发布工作流仍可发布并发起通用 work 任务。节点、资源或凭据变化使检查上下文失效，失效不阻止发布与执行，只影响已验证授权快照。
- 工作流定义的可选 flow 节点树为 `flow={name, task, outcomes:[{label, next:节点或null, newSession}]}`，可递归嵌套；工作流编辑器在基本信息后提供“节点流程”区：新建工作流默认根节点且只有结论“完成”（无后续节点）；节点可递归添加下一节点、每条结论可填名称、有下一节点时可勾选“独立新 session”；可添加/删除结论（界面至少保留一条，不是运行时校验）、移除下一节点；不增加节点/树结构校验或新的发布阻断，资源/权限、自动保存、可选自检与发布不可变机制不变。
- **任务提示词模板与已知工作流目录**：工作流定义的可选 `taskPromptTemplate={prompt, inputs:[{label, hint, defaultValue, required}]}`：输入项最多 12 个，trim 后 label 最长 80、hint 最长 200、defaultValue 最长 500、prompt 最长 8000；空 label 丢弃，重复 label 只留第一个（按截断后文本判重）；未配置或归一后为空时为 null。模板随草稿修订保存、发布时随发布修订冻结，之后编辑草稿不影响已发布模板。节点提供 RPC `workflow.catalog` 与人工鉴权的 `GET /api/workflow-catalog`，返回 `localNodeId` 与固定形状条目 `{nodeId,nodeName,nodeDescription,local,online,workflowName,description,revision,selfChecked,taskPromptTemplate,lastConnectedAt,discoveryFetchedAt}`：本机条目来自本机对自身的可见工作流摘要（在线状态恒为 true，时间字段为 null），远端条目来自已关联节点的发现摘要缓存（`lastConnectedAt` 为最近连接时间、`discoveryFetchedAt` 为发现获取时间，可能缺失）；目录不含地址、凭据、资源、权限或 flow，只是本机可见加直连发现的视图，不是全局能力目录。面板与网页的提交任务表单提供“已知任务流”选择列表，选中自动回填 `targetNodeId` 与 `workflowName`，手动修改这两个字段即解除或重新匹配选择，目录加载失败只提示原因、不阻碍手填提交；选中条目带模板时表单渲染输入项（展示填写说明与默认值），未填项用默认值，任务描述按“任务输入块 + 任务提示词块 + 可选补充说明”组装，必填项既没填也没有默认值时在发起表单拦截提交（前端检查，拼装后描述仍受服务端 20000 字描述上限约束）。模板只是发起任务的信息辅助：不是程序化规则，不保证执行行为，不参与任务路由、权限、资源、flow 与自检门控，不进入任务快照；远端条目及其模板来自直连发现缓存，可能滞后于发布方最新状态；任务提示词模板与其默认值随发现交换发给允许调用的关联节点，不应携带凭据等敏感值。
- 可选工作流的动作权限由节点上限与工作流申请求交；凭据登录能力只是可行性。只读、可写是界面预设，不保存为独立权限开关。求交与自检用于草稿检查：只有当前已发布修订、当前上下文且自检通过时，才记录已验证的有效动作授权快照（`effectivePermissions`）并写入任务记录；自检未执行、未通过或检查失效时任务仍可执行，但不携带已验证动作授权（`admittedPermissions` 为空），任务记录 `selfChecked=false`。任务执行层没有强制动作白名单与强沙箱，写入与发布类动作只以执行提示约束。
- 缺省通用 work 任务不走动作授权：worker 仅做本机工作区操作，凭据不进入任务快照；它当前没有执行层强制动作白名单，因此只应接入可信节点并提交可信任务。
- 节点自检是可选诊断，不是生效、接任务或发布的门槛：结果被记录、展示并作为自检状态对外提供，不构成保存并生效（一步保存并应用）节点配置、发布工作流、生成草稿、创建/接取/执行任务的前置条件，未自检或自检未通过只作提示；顶部全局“自检”只在整份草稿没有未保存配置修改且没有待提交凭据时可用（有任意未保存改动或未提交凭据时禁用并提示“保存后可自检”），可用时 `nodeConfiguration.check` 不带候选 `config`、只检查已保存 desired；服务端 `nodeConfiguration.check` 的候选 `config` 能力仍保留（带候选时只检查候选、不写 desired、不落盘候选资源），与页面按钮的组合是两回事；每个资源的“检查资源”按该资源自身状态判定——仅当该资源已应用、自身没有未保存改动且没有待提交新凭据时可用，编辑另一个已保存资源不影响它，新加或自身有改动的资源显示“尚未保存”或“保存后可检查资源”、按钮禁用；保存缺凭据的预检会自动展开对应资源卡，登录方式为 `none` 的 Git 等资源显示“需要登录时请选择访问令牌或用户名与口令”提示；但监听未实际运行等真实运行状态与结构校验错误仍按现有错误语义处理。自检对模型执行最小真实请求。固定模型失败只借用 DSH 默认模型做诊断，不替换执行绑定；模型、配置存储和访问保护不满足时只记为自检提示，不阻止保存与应用。资源可先做无副作用读取；显式运行自检且操作员明确 confirmWriteActions 确认后，自检会对资源上限声明的“修改工作区”与“本地提交”做真实写入验证并尽力回滚清理，无法回滚时披露残留位置并要求手动处理（见第 11 节）；推送、创建 MR、合并和部署没有经过明确测试目标实测时，仍不能作为已验证能力。默认监听 `127.0.0.1:8657`，访问口令首次生成并保存在凭据服务，直接回环免口令（人工入口与操作员 API 共用同一判定），转发头和不同 Host 不享受豁免。
- 节点配置页的“连接与访问 → 节点互联”区域显示本节点访问地址与互联口令，可显式读取或轮换口令，并管理已关联节点的添加、测试连接和移除，查看对端发现信息并按需刷新；入站屏蔽通过 RPC `nodeBlocks.list` / `nodeBlocks.add` / `nodeBlocks.remove` 添加、移除与列表；普通配置读取与 `GET /api/settings/overview` 只返回口令是否已生成，不回显明文；口令只在显式操作时返回——设置页“显示访问口令”（`POST /api/settings/access-token/reveal`）与面板“显示口令”（RPC `nodeConfiguration.revealToken`，互联口令对应 `nodeLink.reveal`）。轮换访问口令清空全部网页会话后，新口令在设置页常驻横幅展示，可复制或手动隐藏，隐藏后仍可用上述显式操作重新查看；口令不进入日志、审计与浏览器存储，审计只记 viewed/rotated 等安全参数。

### 失败处理与交互层职责

源节点返回结构化错误，不生成任务拆解：`FIT_ASSESSMENT_FAILED`、`NO_CANDIDATE_CONNECTED`、`EXECUTION_FAILED`、`EXECUTION_TIMEOUT`、`WORK_POLICY_REVOKED`、`WORKFLOW_BINDING_INVALID`、`RESULT_ARTIFACT_MISSING` / `RESULT_ARTIFACT_MISMATCH` 等。适配推断失败不广播；没有广播目标时立即以 `NO_CANDIDATE_CONNECTED` 失败；有目标但到期无人获授或没有候选接受时同样以 `NO_CANDIDATE_CONNECTED` 失败。执行一旦开始或获得执行资格后失败就终止并汇报，不自动广播、不重试、不换工作流、不重选；策略收紧或工作流绑定失效在步骤边界以策略错误终止。DSH 会话、QQ 会话 AI 和网页可以根据错误码建议用户补充描述、拆成多个独立任务、检查节点可达性或调整期限。多个独立任务仅由交互层通过 `requestId` 关联，不进入节点协议父子任务模型。

### 可维护性边界

- 核心对象与状态机位于 `lib/node-service.mjs`，不依赖 DSH、QQ 或浏览器；固定广播目标计算 `computeBroadcastTargets(peers, seenNodes)`、统一截止判断、遴选队列与适配推断钩子都在该核心或纯函数中；传播过滤器的精确列表、布隆编解码、校验与查询位于纯模块 `lib/propagation-filter.mjs`；适配推断钩子可注入，核心不直接调用模型。
- 通用任务执行器位于 `lib/dsh-work-runner.mjs`，是节点核心的可注入适配器，工作流节点流程推进也在该文件；每次任务运行前由执行节点读取本机能力快照，并把插件简报注入单轮任务或 flow 节点提示；单轮执行前与每个 flow 节点/新 session 开始前由执行节点调用注入的策略复核钩子（执行许可、节点可执行（监听实际运行、执行器可用）、绑定复核、工作模式），任务记录不携带模型凭据。
- 轻量适配推断适配器位于 `lib/dsh-fit-assessor.mjs`，由插件装配成 `fitAssessor` 注入；它直接调用 DSH LLM 服务的单轮 `stream`，不传工具、不创建 Agent 会话，超时/模型错误/非法 JSON/非法字段均以 `FIT_ASSESSMENT_FAILED` 抛错，不在此做匹配工作流的二次硬校验。术语与提示简报的单一代码源位于 `lib/mesh-briefing.mjs`，本机能力安全快照由 `NodeConfiguration.localCapabilityContext()` 从 applied 配置生成。
- DWMWorkspace 工作区管理位于 `lib/dwm-workspace.mjs`：幂等创建与任务会话归组，失败只 warn，不阻断任务执行与插件加载。
- 策略枚举与归一、任务定向控制、工作流访问范围判定、已发布名称查询与自动推断候选过滤位于 `lib/access-policy.mjs`（纯函数，不依赖 DSH）；节点策略与调用范围的读取、计划与绑定复核由 `NodeConfiguration` 提供，经注入的 provider 进入节点核心。
- HTTP 解析与节点协议位于 `lib/node-http.mjs`，统一任务投影与文件解析位于 `lib/task-center.mjs`，网页界面位于 `lib/web/`，DSH 面板位于 `client.js`。
- 工具定义位于 `lib/node-tools.mjs`，DSH 只做适配。
- 旧单机修 BUG 流水线、旧 BF 任务、旧工具/RPC 与旧运行数据已删除，不保留迁移或兼容层。
- 节点 Bot（面板页签、线程与卡片、Bot 工具与 `bot.*` RPC、附件路由与节点配置字段）与定时自动化（规则、调度与设置页入口）已整体删除，不保留迁移或兼容层，旧 `node/bot/`、`node/automation/` 运行数据不迁移；操作审计改为独立模块，落节点根目录 `audit.jsonl`。
- 后续新增工作流、网关、存储或认证方式时，应通过适配器接口接入，避免在任务状态机中加入条件分支。

### 任务会话归组（DWMWorkspace）

插件启用后等待 `workspaceRegistry` 服务就绪，再在 DSH 数据目录的 `dsh-dev-worker-mesh/workspace` 查找或创建标题为 `DWMWorkspace` 的工作区，并把插件创建的 mesh 节点任务会话归组到该工作区。通过 `workspaceRegistry.findByMainDirectory` 复用已有同目录工作区，不依赖初始化未完成时 `create` 的按目录去重；若该目录下存在多个历史遗留的 `DWMWorkspace`，保留已归组会话的（没有则保留首个），经 `workspaceRegistry.delete` 清理其余会话为空的重复项，保留仍有会话的项与无关工作区。归组只影响侧栏分组，实际 cwd 仍为该任务的任务工作区 `tasks/<uuid>/workspace`；不设置全局默认工作区，不修改既有工作区与 QQBOT 配置，不手改 workspace.json，一律经 workspaceRegistry API。workspaceRegistry 未注入或任一步失败时优雅降级、只记录 warn，归组失败绝不阻断任务或插件加载。

### 当前明确不做

- 不做节点通信传输加密；节点协议使用互联口令、关联凭据和任务临时凭据鉴权。
- 不做多跳结果/文件中继。
- 不做中间节点拆任务或权限提升。
- 不做全局能力目录、跨节点工作流编号或除直连发现外的自动目录；任务绑定与工作流定向仍只用工作流精确名称。
- 不内置协作网络拓扑探测、聚合或专用工作流；适配推断与固定广播不执行多节点结果汇总。
- 不对恶意节点做技术强制：工作模式、允许转发/执行、调用范围、调度许可与资源动作上限对遵守协议的节点生效，源节点无法验证远端节点是否真的遵守；入站屏蔽同样不是对恶意节点的技术防御（对方可换 IP/ID 或持有效凭据），IP 匹配在反向代理/NAT 下可能误伤或失效。
- 不做每任务独立端口。
- 工作流节点流程不做并行/汇合/循环、快照版本管理、自动摘要与运行中重试，不是独立工作流运行引擎。
- 不把 DSH 或 QQ 凭据写入任务、报告或节点协议。
- 通用 work 任务当前没有单独的人工审批门或强沙箱：无人值守 worker 以节点用户权限运行（danger-full-access、无审批），仅通过提示约束不 push、不创建 MR、不合并、不部署。

## 需求、场景故事与测试用例

以下每项需求写清用户场景与可验收结果。只有明确的场景故事才要求完整测试用例，并列出对应测试文件；纯架构规则与一次性清理不硬编故事或测试。下列测试文件均包含在 `npm test` 中运行，单文件复跑用 `node --test test/<文件>.mjs`。自动化测试证明接口与行为；涉及真实 DSH、网页或多节点环境的验收以实际环境结果为准。

### 1. 单端口节点任务服务

**用户场景**：用户通过 DSH 会话、QQ 网关或网页提交任务，只需给出标题和描述；节点先持久化并返回任务号，用户按任务号查看状态与结果、下载产物。

**可验收结果**：

- 提交后先落盘并返回任务号与页面地址；任务目录以 UUID 隔离；
- 内置 `probe` 不调用 AI 或命令，直接返回配置文本并记录成功；`file-echo` 闭环验证文件上传下载；
- 任务文件支持流式上传、按文件 ID 下载和 Range 请求；恶意文件名不能越界；
- 任务页展示任务号、状态、结果、失败信息和文件清单；
- 设置访问口令后人工入口需登录，未设置时公开；直接本机环回免口令对人工入口与操作员 API（`/api/settings/*`）同样适用，转发头与不同 Host 不享受豁免；节点路由不受人工口令影响；
- DSH 主面板含任务、工作流、节点配置三个页签，默认打开任务页；插件不提供专用对话入口或会话模式，需要对话时使用 DSH 原有入口；节点网页只有任务中心与 `/settings`。

**场景故事与测试**：

- 探针任务端到端：UUID 目录、结果与状态 → `test/node-service.test.mjs`
- 文件上传、Range 下载与路径隔离 → `test/node-service.test.mjs`
- 任务页内容、公开访问与口令保护登录 → `test/node-service.test.mjs`
- DSH 面板页签组织与默认任务页 → `test/client-panel.test.mjs`

### 2. 多节点协作：动态节点、多跳邀请与直连回源

**用户场景**：用户本机节点做不了的任务，经已关联节点转发到能做的节点；执行节点直连源节点接受、执行并回传产物；中间节点只转发、不接触结果。

**可验收结果**：

- 动态直连成功后双方保存节点，重启后加载并重连；
- 源节点确认本机无法完成后才广播：没有匹配工作流/本机不适合时按固定程序逻辑计算广播目标，向当前全部有关联地址且未被传播过滤器判定覆盖的节点并发同一 offer；离线节点仍可成为目标，缺少出站凭据只警告跳过且不写入过滤器，没有最大跳数；节点按 `offerId` 去重，直接收件节点不会因自己出现在过滤器中而跳过处理；
- 每个中间节点把自己的 nodeId 加入传播过滤器再转发给未被过滤器覆盖的直接关联节点；环状、全连通或多分支拓扑不会主动发回已覆盖节点；同一 offerId 经不同分支并发到达时接收端只处理一次，但共同邻居仍可能收到两份在途邀请；
- 邀请包装只携带 `seenNodes`，offer 携带源、任务、统一截止 `expiresAt`、任务 `selfChecked`、当前任务标志与目标节点/工作流名称要求（如有）；协议版本 5，版本不一致的邀请直接被拒绝，关联节点需同一版本；任务截止 `taskDeadlineMs` 默认 2 小时（`expiresAt = createdAt + taskDeadlineMs`），`selectionMs` 默认 30000ms（可按节点或任务覆盖）；没有 `offerTtlMs`、`maxHops`、`hopCount`、`previousHop`、`offerExpiresAt` 或 `acceptDecisionMs`；
- 有目标的任务只由目标节点接取：非目标 accept 返回 `TARGET_MISMATCH`，目标可经多跳转发到达，目标不能执行则任务失败、不回退；任务要求工作流名称时候选必须回传与要求名称一致的本地绑定，否则不接受；不能接取且不允许转发的节点发送诊断性拒绝，源节点只记录、不写任务状态；
- 遴选截止前到达的候选全部排队，到 `selectionDeadline` 按 `selfChecked=true` 优先、否则最早到达唯一授予，其余拒绝；到点无候选则继续等待，超过遴选时间后第一个到达的有效 accept 立即获授、其后拒绝；
- 候选必须直连源节点才能接受；候选 accept 时自报自身当前自检完成状态 `selfChecked`，accept 请求超时跟随 offer 剩余有效期（剩余时间加 5 秒余量）；授予后任务记录更新为获授候选上报的 `selfChecked`，它只是调度偏好与展示信息，不构成接单或执行门槛；授予仍唯一；
- 执行节点直接向源节点文件接口上传产物并提交结果；源节点校验清单后完成；获授后失败不自动重试、不自动新建任务；
- offer 临时凭据、attempt 凭据、邀请接受与执行截止全部以同一个 `expiresAt` 判断；到达或超过该时间邀请被丢弃、新 accept 被拒绝、已排队候选全部废弃、已授予任务以 `EXECUTION_TIMEOUT` 失败；有效期内无人获授时以 `NO_CANDIDATE_CONNECTED` 失败；没有可发送目标时立即失败。

**场景故事与测试**：

- 多跳转发与传播过滤器排除、回环/已覆盖节点不重发、直接收件不被自身过滤、并发共同邻居只处理一次、缺少凭据目标不写入过滤器且可由其他分支补上、离线关联目标、缺少凭据/地址、无目标立即失败、过期邀请丢弃、统一 `expiresAt` 凭据与执行失败、遴选窗口内排队与到点授予的 `selfChecked` 偏好、窗口结束后先到先得、并发唯一授予、到期竞态、适配 local/forward/error 与候选误转发（`SOURCE_UNREACHABLE` 不广播）、文件直连回传、获授失败后不自动重试、协议版本 5 → `test/node-network.test.mjs`；精确/布隆转换、固定体积、校验与误判边界 → `test/propagation-filter.test.mjs`
- 目标定向与名称绑定、工作模式判断、许可开关与诊断拒绝、策略边界复核 → `test/task-targeting.test.mjs`

### 3. 节点协议鉴权：互联口令、关联凭据与任务临时凭据

**用户场景**：用户在节点配置页输入对方地址与互联口令发起节点关联（或用 `dev_worker_peer_add` 工具）；关联后任务只派发给已关联节点，任务凭据只对当前任务有效。

**可验收结果**：

- 普通配置读取不回显互联口令；只有显式操作才显示或复制；轮换后旧口令不能发起新关联；访问口令同理，只在显式“显示访问口令/显示口令”操作时返回，普通读取与概览只说明是否已配置；
- 错误口令、自己或非法地址被拒绝且不留半关联；关联重启后加载并重连；移除关联立即撤销该方向凭据；
- 节点协议按路由分流校验：identity/discovery/offers 用关联凭据，peers/join 用互联口令，accept 用 offer 凭据，文件/详情/结果用 attempt 凭据；人工口令与节点凭据互不通用；缺失或无效返回 401，过期或终态返回 403；
- 入站屏蔽按精确 IP 或节点 ID 拦截节点协议路由，被屏蔽来源收到 403 `NODE_BLOCKED`，不影响人工入口与已有关联（见第 12 节）；
- offer 凭据只用于接受本次邀请；attempt 凭据绑定 taskId、attemptId 与用途，截止或终态后失效；明文不进入任务视图、任务目录和日志；
- 临时凭据过期不断开已建立的关联，仍可派发并完成新任务；轮换本节点互联口令不影响既有对端关联；
- 节点协议不提供传输加密，按可信局域网或 VPN 处理。

**场景故事与测试**：

- 口令读取/轮换与鉴权隔离、关联发起与管理、offer/attempt 凭据生命周期、凭据过期后关联保留 → `test/node-linking.test.mjs`
- 节点协议鉴权回归：带凭据的多跳探针与文件回显仍成功 → `test/node-network.test.mjs`
- 节点配置页节点互联区契约 → `test/client-panel.test.mjs`
- 凭据存取适配（保存、读取、删除与稍后准备后可用）→ `test/credential-store.test.mjs`

### 4. 统一任务中心

**用户场景**：用户在 DSH 面板或网页端查看、搜索、筛选全部本机任务与接收的远端任务，查看详情与结果并下载文件。

**可验收结果**：

- 两端列出全部本机节点任务与接收的远端任务（带“接收的远端任务”标签、来源节点与执行位置），任务列表与详情携带 `selfChecked`、工作流匹配三态：`workflowMatched`（true / false / null 未评估）、`matchedWorkflowName` 与可选 `workflowMatchLabel`，以及可选的 `targetNodeId`、`requestedWorkflowName` 与 `selectedWorkflow`（执行节点、名称、修订、选择方式），按创建时间倒序；
- 网页与 DSH 面板的任务列表和详情对有匹配的本地/获授节点推断标志显示“工作流匹配”徽标并可展示匹配已发布工作流名称，false 显示低强调“未匹配工作流”，null 不显示；详情展示目标节点、要求的工作流名称与实际绑定的工作流；该标志只用于提示、搜索与展示，本机执行还是广播由工作模式、任务目标与工作流名称等规则决定；
- 支持按任务号、标题、描述或来源节点搜索，按状态组筛选；显示总数、筛选计数与空态提示；
- 详情展示标题、类型、状态、入口、来源/执行位置、时间、说明、结果摘要、错误与文件清单；
- 文件下载走统一鉴权（网页用人工访问口令，DSH 用宿主登录态），流式响应且不暴露磁盘路径；
- `/`、`/tasks`、`/tasks/:id` 是同一单页并支持深链；轮询失败保留当前数据并提示，恢复后自动更新；
- 旧 BF 任务号在两端均返回 `TASK_NOT_FOUND`，不再出现在列表或文件路径中。

**场景故事与测试**：

- 读模型字段归一与脱敏、工作流匹配三态/名称截断/搜索、目标/要求名称/实际绑定投影、搜索与状态筛选、下载鉴权与 Range、旧任务号 TASK_NOT_FOUND → `test/task-center.test.mjs`
- 网页单页、深链、登录保护与刷新反馈、任务卡片与详情工作流匹配三态徽标、可选发布字段与详情新字段 → `test/web-task-center.test.mjs`
- DSH 面板任务中心页签、统一任务 RPC 与工作流匹配三态展示、可选发布字段与详情新字段 → `test/client-panel.test.mjs`

### 5. 节点配置与自检

**用户场景**：用户在“节点配置”页配置节点模型、工作区、Git 资源与动作上限与登录凭据；改完直接点主按钮“保存并生效”一步生效，资源登录凭据随这次提交一次带上（无单独保存/清除），自检是可选诊断提示，保存并生效与接取任务都不以自检通过为前置。

**可验收结果**：

- 默认监听 `127.0.0.1:8657`，首次生成强访问口令；仅直接回环免口令（人工入口与操作员 API 共用同一判定），伪造转发头或不同 Host 不享受豁免；轮换口令使旧会话失效，新口令在设置页常驻展示并可用显式 reveal 重新查看，不进入概览、日志、审计与前端存储；
- 一步「保存并生效」依次校验 `expectedRevision`、结构与真实应用，并原子写入随 `resourceSecrets` 提交的资源登录凭据：并发或修订漂移返回 `CONFIG_CONFLICT`、结构错误返回 `CONFIG_INVALID`（两者都不改 desired、不动凭据），非法凭据入参（非对象/非非空字符串/未知资源编号/给 `none` 传凭据）返回 `RESOURCE_SECRETS_INVALID`、新资源或切换登录方式缺新凭据返回 `SECRET_REQUIRED`（校验或写失败回滚本轮已写凭据且不改 desired/applied/secretRevisions、不落盘）；应用真实失败恢复上一生效配置与原监听并保留 desired 与已一致凭据供重试（无需重传）；保存不要求先自检，未自检或自检有提示都能生效；
- 顶部全局“自检”只在整份草稿没有未保存配置修改且没有待提交凭据时可用（有任意未保存改动或未提交凭据时禁用并提示“保存后可自检”），可用时只检查已保存 desired；服务端 `nodeConfiguration.check` 的候选 `config` 能力仍保留（带候选时检查候选、不写 desired、不落盘候选资源），与页面按钮的组合是两回事；检查记录按内容哈希与凭据修订识别新鲜度，编辑内容或任一资源凭据修订变化都使旧检查不再是当前检查（`nodeView().check`/`appliedCheck` 可能为 null），保存并生效时同一内容且凭据一致的通过记录随新修订沿用；`appliedCheck` 仍是 revision 级；
- 资源“检查资源”按该资源自身状态判定：仅当该资源已应用、自身没有未保存改动且没有待提交新凭据时可检查，只检查已应用（applied）资源；编辑另一个已保存资源不影响它，新加或自身有改动的资源显示“尚未保存”或“保存后可检查资源”、按钮禁用；
- 资源登录凭据只经 `nodeConfiguration.confirm` 的 `resourceSecrets` 一次写入 DSH 凭据服务：资源被移除、切到 `none` 或 `none` 资源遗留历史 secret 会删除凭据，token/basic 切换必须提交新凭据覆盖、切回旧方式旧凭据不复活，只有实际凭据变化才让 `secretRevisions[id]` 自增；`nodeView.resourceSecrets` 只暴露每个资源的 `configured` 与 `revision`、不含凭据值，public 视图不含 `credentialRef`，确认审计只记修订与条数不记值；
- 保存缺必填凭据的预检会自动展开对应资源卡并提示补填；登录方式为 `none` 的 Git 等资源显示“需要登录时请选择访问令牌或用户名与口令”提示；Git 检查错误区分仓库要求登录（未携带凭据）、拒绝已保存凭据与其他失败（脱敏首行），错误文本不含凭据；
- 模型可继承 DSH 默认或固定绑定；固定模型失败只探测默认模型用于诊断，不修改绑定；没有可访问模型时自检给出提示（自检本身不阻止保存与应用），任务执行按现有失败语义终止并汇报；
- 资源凭据只保存引用（DSH 凭据服务）；动作上限只能收窄；动作上限是请求求交与自检语义，不是执行层强制白名单，与决定“哪些源节点可调用工作流”的调用范围是两套独立机制；
- 节点策略字段 `workMode`（默认 `resource`）、`allowForward`（默认 true）、`allowExecute`（默认 true）、`schedulingGuidance`（默认 `inferred`）随保存、自检、应用与读取往返，旧配置缺失字段按默认归一，不产生新的自检项，调度许可不参与启动自检或就绪；
- 工作流调用范围保存在 draft/published，随发布生效、不随自检失效；节点内未归档已发布工作流名称唯一，发布重名拒绝，归档释放名称；
- 未经实际验证的写入能力不得显示为可用；
- 自检结果被记录、展示并作为自检状态对外提供（发现摘要中的已发布工作流 `selfChecked`、任务记录与邀请/accept 的 `selfChecked`、本机能力摘要中的自检状态）；`selfChecked` 或授权快照缺失不阻止保存、发布、接单与执行，多个远端候选仍可按 `selfChecked` 优先（调度提示，不是强制门槛）；

**场景故事与测试**：

- 默认值与口令存储、回环边界、一步保存并生效（冲突与结构错误不改 desired、应用失败保留 desired 与凭据可重试、未自检直接生效）、事务化资源凭据随保存提交（`confirm` 带 `resourceSecrets`、`RESOURCE_SECRETS_INVALID` 与 `SECRET_REQUIRED`、写失败回滚不改 desired/applied/secretRevisions）、登录方式切换与移除资源的凭据清理与切回旧方式不复活、凭据修订变化使陈旧检查不再复用、Git 检查三类错误与凭据脱敏、候选自检不写 desired 与按内容的新鲜度、模型诊断、资源授权与检查时效、节点策略字段往返与默认、工作流 access 往返、已发布名称唯一性 → `test/node-configuration.test.mjs`；策略/控制枚举归一、任务定向控制、访问范围判定与已发布同名查询 → `test/access-policy.test.mjs`
- 节点配置页独立入口与编辑契约、一步「保存并生效」且顶部自检在整份草稿有未保存改动或未提交凭据时禁用（必不保存应用）、可用时只查已保存配置、每个资源「检查资源」按自身状态启用、缺凭据预检展开资源卡、写入确认先于自检、`nodeConfiguration.revealToken` 显示口令、工作与权限区、调用范围区 → `test/client-panel.test.mjs`

### 6. 可选高级工作流

**用户场景**：用户在独立“工作流”页签以左右分栏定义可复用工作流（名称、说明、资源范围、动作申请、调用范围与可选节点流程），可不经自检直接发布（界面自动保存当前草稿），并在已发布工作流详情中按“发起任务”执行（面板自动携带本机节点 ID 作为目标与该工作流的发布名称，不发送工作流 ID；发布修订带任务提示词模板时，面板渲染输入项并按模板组装任务描述，未填用默认值、可加补充说明）；普通任务提交也可按精确名称请求工作流。

**可验收结果**：

- 草稿可自由保存但不能执行；编辑形成新修订且不影响已发布版本；发布不要求自检通过，界面在发布前自动保存当前草稿；
- 权限由节点上限与工作流申请求交，只能收窄；节点禁止某动作时任何工作流不能自行开启取得；
- 必需能力缺失或不可用、节点、资源或凭据变化使旧检查失效时，发布与发起任务不受阻止，但不再记录已验证授权快照；
- 工作流任务归一为通用 `work` 任务，任务只保存要求的工作流名称；执行节点按名称精确匹配本机已发布工作流并绑定其本地 ID 与修订，资源快照只含工作流选中且仍存在于执行节点生效配置中的资源；工作流没有跨节点 ID，没有全局能力目录或除直连发现外的自动目录，任务可由任意持有同名已发布工作流且调用范围允许的关联节点执行；绑定后任务记录 `workflowMatched=true` 与 `matchedWorkflowId/matchedWorkflowName`，并携带 `selfChecked` 与授权快照（自检通过时为已验证的 `effectivePermissions`，否则为空且 `selfChecked=false`）；flow 节点提示同样注入插件简报；
- 调用范围四档（`public`/`owner`/`explicit`/`nodes`）按任务源节点判定：`owner` 无默认豁免，显式指定名称不能绕过节点名单，`explicit` 仅任务明确请求时可用且不进入自动推断候选与模型/worker 能力摘要，范围随发布修订生效；节点内未归档已发布工作流名称唯一，发布重名拒绝（409），归档释放名称，不同节点可同名；
- 工作流定义可含可选 flow 节点树：编辑器“节点流程”区在新建工作流时默认根节点且只有结论“完成”（无后续节点）；节点可递归添加下一节点、每条结论可填名称、有下一节点时可勾选“独立新 session”；可添加/删除结论（界面至少保留一条，不是运行时校验）、移除下一节点；不增加节点/树结构校验或新的发布阻断；
- 带 flow 的任务在准入时由已发布 flow 随 work 进入任务快照，任务仍是一条普通 NodeService 任务，不新开流程实体或步骤状态机；提交任务的 description 作为启动节点附加输入；
- 执行由 AI 结论推进：每个节点给 AI 提供仅对该 Agent 可见的 `dev_worker_workflow_next(conclusion)` 工具，仅按当前节点结论 label 匹配并固定第一次有效选择，无效/重复结论不推进；运行器在当前 Agent 轮次与全部子代理结束后才处理选择；结论无 next 或没有有效选择时任务自然结束，最后节点回复作为 summary，业务“失败”只是普通结论；技术错误与超时保持原失败语义，不触发结论，不自动重试/补选/追问；
- 结论 next 非独立新 session 时在同一 session 用 followup 继续并保留历史；是独立新 session 时等旧 session 完全结束并释放后新开 session（同任务工作区、模型、standard preset、danger-full-access、DWMWorkspace 归组），新 session 只收到下一节点任务和触发它的结论名，不带旧对话或上一节点回复，跨节点信息通过同一任务工作区的文件传递；整链共享任务 deadline，失败/超时/取消语义沿用原执行器；
- AI 草稿生成分析描述或粘贴的流水线文件，并按描述规划极简节点流程（flow）：提示词要求节点树结构（节点 name/task 与结论 label/next/newSession），至少一个启动节点、每节点至少一条结论，输入只是项目介绍时也要规划简洁可执行的工作流而非只写元信息；返回的 flow 经与手工编辑相同的归一化规则清洗（丢弃多余字段，不新增结构校验或发布阻断），缺失或畸形时节点流程为空、不阻断保存与发布；同时优先复用节点现有资源，也可以提议新资源；提议经过与节点资源相同的规则校验（类型、地址、动作上限、key 唯一与格式，含凭据字段的提案被拒绝），无效提案被过滤而不是成为空壳，缺失必填信息由模型在草稿说明中指出；发布或自检前界面自动保存草稿时服务端为有效提案分配真实资源 ID 并把草稿资源与权限绑定到真实 ID，生成过程不修改节点配置，模型不接触凭据值与凭据引用；生成输入使用独立于 4000 字符说明的 20000 字符上限，超限明确报错不截断；新资源未配置凭据或未通过检查时草稿可保存，发布与发起任务不受阻止，但自检无法通过、不记录已验证授权快照；
- 执行层没有强制动作白名单；写入与发布类动作只以提示约束不 push、不创建 MR、不合并、不部署；
- 普通任务中心与表单不出现工作流类型选择。

**场景故事与测试**：

- 权限求交、草稿/发布生命周期、检查失效、免自检直接发布、任务 `selfChecked` 与授权快照、准入、调用范围归一与随发布生效、已发布名称唯一性、AI 草稿拒绝未知引用、AI 提案校验与真实 ID 绑定、保存失败原子性、凭据不进入模型输入、生成输入上限、AI 草稿提示词要求 flow 与模型 flow 的归一化和保存发布保留、flow 缺失/畸形不阻断、flow 归一化与编辑语义、flow 经保存/发布进入任务 work → `test/node-configuration.test.mjs`
- 工作流页签、发布前自动保存草稿、调用范围区与四档选项、已发布工作流发起任务面板（携带本机目标与发布名称、不发送工作流 ID）与普通表单无工作流选择、AI 草稿 placeholder 与提议资源区分展示、生成输入上限前后端一致、节点流程区默认根节点、递归 next 与独立新 session 勾选 → `test/client-panel.test.mjs`
- 按名称计划与冻结资源/flow/修订、四种访问范围判定、绑定复核拒绝归档/改名/同名复用/范围收紧/资源缺失 → `test/workflow-binding.test.mjs`
- flow 随 work 快照进入任务并原样转发给执行节点、无 flow 任务不受影响 → `test/work-routing.test.mjs`
- flow 执行：同 session followup 续跑、独立新 session 切换、自然结束与最后节点 summary、无效结论不推进、结论工具的 Agent 作用域、技术错误维持原失败语义 → `test/flow-work-runner.test.mjs`

### 7. 通用 work 任务：本机适配推断、工作流匹配与固定广播

**用户场景**：用户只填标题和描述提交通用任务，可选目标节点 ID 与工作流精确名称；无目标时源节点先依据本机生效环境、资源与已发布可用工作流做本机优先判断（按工作模式做单轮无工具轻量推断或名称绑定），本机适合才在本机执行，否则按固定路由规则向已关联节点广播任务邀请；有目标时只由目标节点接取；候选节点先做同样的本机判断，适合才接单，不适合继续按历史转发或由更远节点接单；获授执行节点回传摘要与产物。

**可验收结果**：

- 提交只要求 `title` 与 `description`，可选 `targetNodeId`、`workflowName`、`selectionMs`、`taskDeadlineMs`；不出现 mode、任务类型或执行模板；目标节点按 UUID 校验，工作流名称按保存后的名称精确匹配；
- 无目标、有名称时：本机唯一可用且允许执行才绑定本机工作流执行，不做适配推断、不广播；名称不存在或不唯一时转由网络处理。无名称时按工作模式：`resource` 先推断，输入仅任务标题/描述与本机安全能力摘要（环境、资源允许/已验证动作、按调用方过滤并排除 explicit-only 的已发布可用工作流），不调用工具、不创建 Agent 会话；只有存在与目标匹配的已发布可用工作流且环境资源支持时 `verdict=local` 与 `workflowMatched=true`，否则 `forward`；`workflow-auto` 只能从获准候选中选择并绑定，匹配不到广播、不回退通用 work；`workflow-strict` 不本机执行无名称任务，目标为本机则失败；推断失败任务 `FIT_ASSESSMENT_FAILED` 且不广播；未知/没有匹配时不因存在通用 worker 或任意资源就判本机执行；
- 有目标时：非目标绝不接受，目标不能执行则失败、不回退，目标可经多跳转发到达；目标为本机时只本机判定，不可执行则失败且不广播；广播后源节点不再参与候选；
- 插件简报注入单轮 work 与 flow 节点提示，含术语、本机环境/资源和已发布工作流摘要（按调用方过滤，排除 explicit-only）、匹配标志提示、调度许可段落（`declared`/`inferred` 注入，`global` 不追加）以及不探索不先调用工具、未匹配时首行 `CANNOT_COMPLETE: 原因` 立即停止、不自行转发广播和不泄露凭据的规则；本机环境摘要只由执行节点自己提供，不随 offer、不落任务快照；所有 worker 提示完整保留最长 20000 字任务描述，默认提示预算 48000 字符并保护尾部规则；
- `workflowMatched`（boolean，可缺省）只是提示/展示标志；本机执行还是广播由工作模式、任务目标与工作流名称等规则决定；显式名称或绑定工作流的任务记 true，内置 probe/file-echo 不推断、未知；
- 本机判断可执行并成功时任务结束且不广播；判定不能本机执行时立即按 `全部关联节点 − 传播过滤器` 广播；执行一旦开始或获得执行资格后失败就终止并汇报（`WORK_CANNOT_HANDLE`、`WORK_RUNNER_UNAVAILABLE` 等），不自动广播、不重试、不换工作流、不重选；无目标立即失败，有过目标但到期无人获授或无人接受以 `NO_CANDIDATE_CONNECTED` 失败，不伪造结果；
- 源节点与候选节点的推断失败都不广播/不接单不转发；候选 `local` 但源节点不可达时返回 `SOURCE_UNREACHABLE`，不得落入转发；候选 `forward` 才加入历史并继续转发；
- 候选接单时回传本机推断的 `workflowMatched/matchedWorkflowId/matchedWorkflowName`，授予后源任务标志跟随获授候选；接收节点远端任务副本使用候选本机结果；工作流匹配与匹配工作流名在两端口任务中心按三态展示；
- 任务携带源节点 Git 仓库地址（不含凭据），接收节点合并自己配置的 Git 仓库；
- 接收节点写入 `remote/<sourceNodeId>/<taskId>/`，任务中心可列出、查看并下载产物；重启后可读；旧格式远端状态以占位标题展示且不视为完成；
- 执行器摘要不回显内部工作区绝对路径；模板化任务描述与任务快照不受适配推断摘要影响。

**场景故事与测试**：

- 本机推断 local 标志记录并执行不广播、源节点 forward 广播、候选 local 接单与标志回传、推断失败不广播、候选 forward 多跳继续广播、候选推断失败不接单不转发、执行已开始后的失败只回报不自动转发、唯一授予、接收任务可见与持久化、无候选失败 → `test/work-routing.test.mjs` 与 `test/node-network.test.mjs`
- 名称/目标定向、工作模式三档、许可开关与诊断拒绝、目标多跳与不回退、策略边界复核、调度许可固定与注入 → `test/task-targeting.test.mjs`
- 单轮无工具适配推断、合法 local/forward 解析、非法输出/超时/模型与快照错误、扫描输入不含凭据、workflow-auto 候选约束 → `test/fit-assessor.test.mjs`
- 单元提示构建（插件简报、本机环境/资源/工作流摘要、调度许可三档注入、匹配标志仅提示、未匹配即停且不探索、20000 字描述与尾部规则预算）、flow 节点简报与摘要脱敏、schedulingGuidance 传入与逐步注入 → `test/dsh-work-runner.test.mjs`、`test/flow-work-runner.test.mjs`
- 本机安全能力快照来自 applied 配置、按调用方过滤、无凭据/IP 或凭据引用 → `test/node-configuration.test.mjs`
- 任务页三页签、按需展开的标题/描述提交表单与可选定向字段、needs_info 分面与工作流匹配三态展示、文案不宣传隔离工作区 → `test/client-panel.test.mjs`

### 8. DWMWorkspace 任务会话归组

**用户场景**：用户启用插件后，DSH 侧栏自动出现 `DWMWorkspace` 工作区，后续 mesh 任务会话自动归组到其下，不再散落在“未分组”。

**可验收结果**：

- 全新安装首次启用即创建；registry 未就绪时不提前创建，由 `ctx.inject(['workspaceRegistry'], ...)` 在服务 ACTIVE 后补建；重复启动幂等，不重复新建、不改名；同目录已有多个 `DWMWorkspace` 时复用并只清理空的重复项；主目录从 DSH 数据目录推导，不硬编码用户路径；
- 任务会话在 `agents.create` 成功后、驱动任务 prompt 前归组；
- 任务执行 cwd 仍为该任务的任务工作区；preset 不变；不设置全局默认工作区；不修改既有工作区与 QQBOT 配置；
- registry 未注入或 ensure/attach 失败时只 warn，不阻断任务与插件加载；并发初始化共享同一次创建；同一会话不重复 attach；attach 有超时保护。

**场景故事与测试**：

- 就绪后幂等创建、历史重复项清理、会话归组时序、隔离与非干扰、降级与超时保护 → `test/dwm-workspace.test.mjs`

### 9. 品牌图标统一

**用户场景**：用户在插件图标、DSH 全局侧边栏入口、设置弹窗分区入口与任务中心网页品牌标看到同一个定稿节点拓扑图标。

**可验收结果**：

- `icon.svg` 为 36×36 viewBox、透明底、5 节点 6 边，自包含可解码、不超过 256 KiB，无背景瓦片、文字、装饰或禁用元素；
- 侧边栏与设置分区图标共享几何，16px 线宽光学补偿（1.8，主图标 1.17），颜色跟随 `currentColor`；
- 任务中心品牌标使用品牌青绿 `#0d9488`，无渐变瓦片与伪元素自绘；
- 四处图标位的节点/边几何与连接关系一致，package.json `./icon` 导出有效。

**场景故事与测试**：

- 四处图标位几何、颜色、约束与跨文件一致性 → `test/icon-brand.test.mjs`

### 10. 删除旧修复流水线（架构规则）

旧单机修 BUG 流水线（PipelineService、BF 任务、旧工具/RPC、旧运行数据）已整体删除，不写迁移或兼容层；`NodeService` 是唯一任务来源。这是一次性架构清理，不单独设场景故事；其现状由既有回归测试保护：旧任务号返回 `TASK_NOT_FOUND`、网页无旧反馈提交入口、DSH 面板无旧页签，见 `test/task-center.test.mjs`、`test/web-task-center.test.mjs` 与 `test/client-panel.test.mjs`。
### 11. 资源自检写入能力真实验证

**用户场景**：用户在知悉自检将真实执行写入动作（SVN 提交会进入仓库历史，可能产生不可回滚的提交与变更）后明确确认；系统在节点数据目录的 `verification/` 临时目录中真实克隆或检出资源、写入探测文件并创建本地提交，完成后尽力回滚与清理；对无法从历史移除的 SVN 探测提交，披露残留修订与位置；回滚失败时报告发生了什么、残留内容在哪里，并要求用户手动处理。

**可验收结果**：

- 验证范围仅限资源上限声明的可验证写入动作：local 支持 `edit_workspace`；git 与 svn 支持 `edit_workspace`、`commit_local`；只执行已声明的动作，未声明的提交绝不执行；`publish_branch`、`propose_change`、`merge_change`、`deploy`、`update_work_item` 等远端动作不在本次验证范围，仍不写入已验证能力；
- 节点自检、单资源检查与工作流自检共用确认门禁：检查范围内存在可验证写入上限的资源时，未传入 `confirmWriteActions=true` 必须以 `WRITE_VERIFICATION_CONFIRM_REQUIRED`（409）报错，说明真实执行写入、可能产生不可回滚的提交与变更、会尝试回滚、无法回滚时报告残留位置并需手动处理；执行前不产生任何写入探测或检查状态变化；工作流自检只在草稿申请了资源上限已声明的可验证写入动作时才门禁，只申请读取或申请动作不在可验证范围时不要求确认；
- Git 验证在临时目录真实克隆（带既有鉴权环境）、写入探测文件并读回、创建本地提交并校验 HEAD 前进，绝不推送；回滚即删除临时克隆，源仓库历史不受影响；
- SVN 验证真实检出、写入探测文件、`svn add` 并 `svn commit`、解析提交修订号；回滚为真实删除探测文件并再次提交；成功后按 residue 披露“探测提交修订 rN 仍永久保留在仓库历史中，无法从历史回滚，已在 rM 删除探测文件”并给出 URL 与修订位置；删除或回退提交失败时标记需手动处理并给出探测文件、URL 与原始修订号；提交结果不明确时提示可能已进入仓库历史、建议检查仓库历史；
- local 验证只在隔离临时目录写入并读回，不修改资源源目录；
- 只有真实执行成功的动作才计入已验证能力并与 read 合并去重；读取被阻断时不执行任何写入探测；写入探测失败不改变检查的读取可达状态，但给出失败原因与阻断性为非真的警告（`WRITE_VERIFICATION_FAILED`、`WRITE_VERIFICATION_ROLLBACK_REQUIRED`、`WRITE_VERIFICATION_RESIDUE`），不让节点不能启动；
- 该确认门禁只约束显式运行的自检；任务接取不运行自检或写入验证、不要求 `confirmWriteActions`，节点配置一步保存并生效与 `/settings` 监听切换也不自动运行自检或写入验证；
- 检查记录新增 `verification` 字段（`actions` 与 `rollback`：状态 clean/residue/failed、逐项位置与 `manualActionRequired`），随配置修订持久化；凭据与口令不进入 `verification`、消息或持久化 JSON；
- 工作流自检在评估草稿前对照当前生效资源检查记录：申请动作属于该资源上限已声明的可验证写入动作，而生效检查缺失、未通过、未证明该动作或凭据修订已变化时，视为待写入验证资源；确认后对这些资源真实重新探测并把结果写回生效修订的检查状态，同步替换该资源旧的 `WRITE_VERIFICATION_*` 提示，再基于更新后的记录评估工作流；更新使旧的已发布检查工作流上下文失效属预期；检查结论新增 `resourceWarnings`，聚合草稿引用的全部生效资源的写入验证失败、回滚与残留提示，随草稿检查持久化可读；

**场景故事与测试**：

- 确认门禁（节点自检、单资源检查、工作流自检）、Git/SVN/local 真实写入验证、仅声明动作裁剪、回滚状态机与残留/手动处理披露、工作流自检刷新旧检查记录并在通过后记录已验证授权快照、`resourceWarnings` 聚合与旧提示清理 → `test/resource-verification.test.mjs`
- 既有节点配置自检与工作流契约回归 → `test/node-configuration.test.mjs`

### 12. 直连节点发现与入站屏蔽

**用户场景**：两个节点关联后，用户在面板节点互联区查看对方节点的基本信息与对本节点可见的已发布工作流摘要，并可按需刷新；用户发现某地址或节点异常请求时，可按精确 IP 或节点 ID 添加或移除入站屏蔽，被屏蔽来源不能再对本节点发起节点协议请求。

**可验收结果**：

- 发现：
  - `GET /api/node/v1/identity`（关联凭据鉴权）响应在原有 `nodeId`/`baseUrl`/`protocolVersion` 基础上增加扁平字段 `name`、`description`、`workflows`、`generatedAt`；
  - 新增 `POST /api/node/v1/discovery`（关联凭据鉴权）：请求 `{protocolVersion, discovery}`，响应 `{ok:true, protocolVersion, nodeId, discovery}`；接收方校验 `discovery.nodeId` 等于认证来源节点、`protocolVersion=5`，保存到 `peer.discovery` 并返回本节点对调用方过滤后的 discovery；发起方也保存对端返回的 discovery；
  - `workflows` 是当前节点未归档、已发布、且对认证调用方允许（调用方 = 对端 nodeId，显式调用语义）的工作流摘要，字段为 `{name, description, revision, selfChecked, taskPromptTemplate}`（taskPromptTemplate 为该工作流发布冻结的任务提示词模板，未配置为 null，仍受调用方范围过滤，只用于远端发起表单展示输入项并组装任务描述），不含工作流 ID、资源、权限、flow、调用范围名单、凭据或额外网络地址，也不共享本地 observed 网卡地址/hostname；范围判断复用 access-policy 的调用方范围判断：`owner` 对远端不可见、`explicit` 在发现列表按显式调用可见、`nodes` 仅名单内、`public` 可见，草稿/归档不可见；节点名称/描述取 applied 配置；
  - `addPeer` 关联成功后做一次双向发现交换；`testPeer` 成功后刷新 `peer.discovery`；`reconnectPeers` 复用 `testPeer`，重启后自动刷新；交换失败只记录 `peer.discoveryError`，不让已建立的关联失败；
  - `peer.discovery` 存储形状为 `{nodeId, name, description, baseUrl, protocolVersion, workflows, generatedAt, fetchedAt}`；peer 记录新增 `discovery` 与 `discoveryError`，`peersView` 原样透出（不含任何凭据）；
  - RPC：`nodePeers.discover {nodeId} -> {peer}`（失败时 RPC 抛错，`peer.discoveryError` 已记录）；`nodePeers.list` 保持现有 `{peers}` 且 peer 带 `discovery`/`discoveryError`；面板节点互联区可查看并“刷新信息”；
  - 没有全局能力目录、跨节点工作流 ID 或局域网节点自动发现；任务仍按工作流名称绑定。
- 屏蔽：
  - 节点根目录 `blocks.json` 持久化 `{schemaVersion:1, entries:[{kind:'ip'|'nodeId', value, createdAt}]}`；可添加/移除精确 IP 或节点 ID（UUID，小写归一）；自屏蔽节点 ID 报 `BLOCK_SELF`，重复报 `BLOCK_ALREADY_EXISTS`（409），不存在报 `BLOCK_NOT_FOUND`（404），非法 kind/value 报 400；加载时忽略非法条目并去重；
  - IPv4/IPv6 归一化：IPv4-mapped IPv6（`::ffff:127.0.0.1`）等价 IPv4；IPv6 规范化；可去方括号/zone；不支持 CIDR/域名/端口；
  - 只拦截入站节点协议 `/api/node/v1/*`；命中返回 HTTP 403 JSON `{ok:false, error:{code:'NODE_BLOCKED', message:'当前来源已被本节点屏蔽。'}}`；人工页面和 `/api/node-tasks` 不拦；
  - IP 只取 `req.socket.remoteAddress`，绝不读 `x-forwarded-for`/`forwarded`/`x-real-ip`；节点 ID 只能在两种可信情形下判断：关联凭据认证成功后得到的 nodeId，或 `peers/join` 通过互联口令验证后报文体里的 nodeId；`x-node-id` 头本身不可信；覆盖 identity、discovery、offers；accept/reject 在凭据有效后按报文体 nodeId 拦截；任务详情、文件和结果在 attempt 凭据验证后按 `auth.grantedNodeId` 拦截；相关 NodeService 核心方法也要防御性检查；
  - 不删除已有 peer、凭据或关联，也不改动出站 testPeer/discovery/广播行为；不影响人工页面，也不阻止本机主动访问对方；
  - RPC：`nodeBlocks.list {} -> {blocks}`；`nodeBlocks.add {kind, value} -> {block, blocks}`；`nodeBlocks.remove {kind, value} -> {ok:true, blocks}`；
  - 边界：屏蔽不是对恶意节点的技术防御（对方可换 IP/ID 或持有效凭据）；IP 匹配在反向代理/NAT 下可能误伤或失效。

**场景故事与测试**：

- 关联/testPeer 双向发现交换、identity/discovery 摘要字段与调用方过滤（owner 不可见、explicit 显式可见、nodes 名单、public 可见、草稿/归档不可见；任务提示词模板随摘要归一携带、发布冻结）、校验 `discovery.nodeId` 与协议版本、交换失败只记录 discoveryError、`nodePeers.discover`/`nodePeers.list` RPC 契约与面板刷新 → `test/node-discovery.test.mjs`
- 屏蔽增删与 `blocks.json` 持久化、`BLOCK_SELF`/`BLOCK_ALREADY_EXISTS`/`BLOCK_NOT_FOUND`/400、IP 归一与 IPv4-mapped 等价、方括号/zone 去除、拒绝 CIDR/域名/端口、加载忽略非法条目并去重、403 `NODE_BLOCKED` 覆盖 identity/discovery/offers/accept/reject/tasks 且不读 `x-forwarded-for`、人工页面与 `/api/node-tasks` 不拦、节点 ID 可信判定、不删除既有关联凭据 → `test/node-block.test.mjs`

### 13. 已知工作流目录与任务提示词模板

**用户场景**：用户发起任务时想看到当前节点已知的已发布工作流（本机与已关联节点的）并直接选择一个执行，自动带上目标节点与工作流名称；工作流作者想在发布时冻结一份固定提示词与发起输入项，让发起人在表单里填参数，提交的任务描述自动包含模板内容，不必每次手写。

**可验收结果**：

- RPC `workflow.catalog` 与人工鉴权的 `GET /api/workflow-catalog` 返回 `localNodeId` 与已发布工作流条目：本机可见（本机对自身的过滤摘要，本机条目恒在线）加已关联节点发现摘要中的工作流与节点信息，条目为固定形状 `{nodeId,nodeName,nodeDescription,local,online,workflowName,description,revision,selfChecked,taskPromptTemplate,lastConnectedAt,discoveryFetchedAt}`，本机在前、远端按节点名/节点 ID/工作流名排序；不泄漏地址、凭据、资源、权限或 flow，来源数据异常归一为空值不抛错；这是本机加直连发现的视图，不是全局能力目录；
- 面板与网页提交任务表单提供“已知任务流”列表（按本机/已关联节点分组，展示所属节点与在线状态），选中自动回填 `targetNodeId` 与 `workflowName`，手动修改这两个字段解除或重新匹配选择，目录加载失败只提示原因、不阻碍手填提交，基本提交不被可选高级字段阻断；
- 工作流定义新增可选 `taskPromptTemplate={prompt, inputs:[{label, hint, defaultValue, required}]}`：输入项最多 12 个，trim 后 label ≤ 80、hint ≤ 200、defaultValue ≤ 500、prompt ≤ 8000，空 label 丢弃、重复 label 只留第一个（按截断后文本判重）、required 仅严格 true 为真、defaultValue 兼容读取 default 字段，未配置或归一后为空时为 null；随草稿保存、发布随发布修订冻结；
- 发起表单（任务提交与工作流页发起面板）渲染模板：输入项展示填写说明与默认值，未填项用默认值，任务描述按“任务输入块 + 任务提示词块 + 可选补充说明”组装；必填项既没填也没有默认值时在发起表单拦截提交；拼装后的描述仍受服务端 20000 字描述上限约束；无模板时行为不变；
- 模板只是发起任务的信息辅助：不进入执行计划、admit 结果或任务 work 快照，不参与路由、权限、资源、flow 与自检门控，不保证执行行为；发现摘要对允许调用方额外携带该模板（仍受调用方范围过滤），远端条目与模板来自直连发现缓存、可能滞后；模板与默认值随发现交换发给允许的关联节点，不应携带凭据等敏感值。

**场景故事与测试**：

- 模板归一（常量上限、非对象归 null、trim 与截断、12 项上限、空/重复 label、default 别名、required 严格 true、幂等）→ `test/task-prompt-template.test.mjs`
- 模板随草稿归一保存、未传保留、null 或空结构清除、发布冻结；不进入执行计划、admit 与任务 work 快照 → `test/node-configuration.test.mjs`
- 模板随 discoveryFor 与关联发现交换携带且发布后冻结、仍受调用方过滤 → `test/node-discovery.test.mjs`
- 目录装配（本机条目字段/排序/模板克隆与非法项过滤、真实配置流水线、多节点本机在前与远端排序、离线与无发现节点、类型防御、不泄漏地址与凭据、同名工作流按节点区分、RPC 契约、HTTP 人工鉴权门与登录后形状、未登录 401）→ `test/workflow-catalog.test.mjs`
- 发起表单模板渲染与组装（值覆盖默认值、缺值用默认值、块顺序、必填由默认值满足、拼装后 20000 字上限拦截）、已知任务流列表/分组/回填/手改失选/加载失败容错/401 回登录、WorkflowRunPanel 与工作流编辑器渲染模板、客户端上限与服务端一致 → `test/client-task-template.test.mjs`、`test/web-task-center.test.mjs`、`test/client-panel.test.mjs`
