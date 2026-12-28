# Podman 多节点组网测试用例目录

> **历史快照说明（2026-12-29）**：本目录中的部分用例名、拓扑和字段仍对应旧协议/旧路由实现，尚未同步到当前的节点协议 v5、有界传播过滤器（`seenNodes`）和统一过期语义。当前行为以 [README](../../README.md)、[行为说明](../../docs/DETAIL.md) 和 [规格](../../specs/dev-worker-mesh/SPEC.md) 为准；容器测试床尚未在当前协议上实际运行。

- 生成时间：2026-12-25T02:14:23.016Z
- 用例总数：15
- 套件说明：smoke 为核心冒烟集；regression 为回归集（含 smoke 全部用例）；full 为全量集。
- 需求编号：REQ-LINK-01、REQ-ROUTE-01..04、REQ-WORK-01、REQ-FILE-01、REQ-AUTH-01..02、REQ-STATE-01、REQ-FAULT-01..02。
- 注意：ROUTE-007 的 workRunner 为测试专用 stub，不是 DSH Agent，仅验证通用 work 的自动路由与产物回传。
- 注意：容器控制面 /lab 接口仅供测试驱动使用，canAccessHuman 固定允许，严禁用于真实环境。

## LINK-001 双节点互联建立与非法请求拒绝

- ID：LINK-001
- 优先级：P0
- 类别：link
- 套件：smoke、regression、full
- 需求：REQ-LINK-01
- 目的：验证两个未关联节点通过互联口令建立双向关联，并拒绝错误口令、自关联和非法地址。
- 前置条件：
  - 创建包含 a、b 两个节点的 Lab，初始均无 peers。
- 步骤：
  1. 检查双方初始 peers 为空。
  2. 用随机错误互联口令从 a 向 b 发起关联。
  3. 用 a 自己的地址与口令向 a 发起自关联。
  4. 分别用空地址与 ftp 地址发起关联。
  5. 确认失败尝试未留下 peer 记录。
  6. 用正确口令双向关联并核对双方 peersView。
- 预期：
  - 错误互联口令返回 PEER_AUTH_FAILED（401）。
  - 自关联返回 SELF_PEER。
  - 空地址与非 http 地址返回 BAD_PEER_URL。
  - 失败尝试后双方 peers 仍为空。
  - 关联成功后双方互见 peer，credentialConfigured 与 inboundCredentialConfigured 均为真。

## ROUTE-001 单跳网络 probe 成功、直达回源与动态 peer

- ID：ROUTE-001
- 优先级：P0
- 类别：route
- 套件：smoke、regression、full
- 需求：REQ-ROUTE-01
- 目的：验证任务从源经中继到达唯一候选，候选直连源节点接受并回传，源节点形成动态 peer。
- 前置条件：
  - chain3：a-b、b-c 双向关联；仅 c 接受 probe；b 不接受 probe。
- 步骤：
  1. a 创建 mode=network 的 probe 任务，指定 probeReply，maxHops=2。
  2. 等待任务终态并核对结果。
  3. 检查 c 的远端任务、b 的任务缺席、a 的动态 peer。
- 预期：
  - 源任务 succeeded，摘要等于指定 probeReply。
  - 任务被授予 c；c 存在该远端任务且 succeeded。
  - b 没有该任务；a 的 peers 含 c 且 source=dynamic。
  - 任务视图不含任何 TokenHash 字段。

## ROUTE-002 四节点链 maxHops 恰好到达

- ID：ROUTE-002
- 优先级：P1
- 类别：route
- 套件：regression、full
- 需求：REQ-ROUTE-01
- 目的：验证多跳转发遵守 maxHops，源任务恰好到达第四跳且候选可执行。
- 前置条件：
  - chain4：a-b、b-c、c-d 双向关联；仅 d 接受 probe。
- 步骤：
  1. a 创建 probe 任务，maxHops=3。
  2. 等待终态并核对授予与远端任务分布。
- 预期：
  - 源任务 succeeded 且被授予 d。
  - d 存在该远端任务；b、c 没有该任务。

## ROUTE-003 maxHops=1 时邀请不达远端并结构化失败

- ID：ROUTE-003
- 优先级：P0
- 类别：route
- 套件：smoke、regression、full
- 需求：REQ-ROUTE-03
- 目的：验证邀请 hop 超限时不产生远端任务，源任务因无候选接受而结构化失败。
- 前置条件：
  - chain3：a-b、b-c 双向关联；c 可处理 probe。
- 步骤：
  1. a 创建 probe 任务，maxHops=1，较短 offerTtlMs。
  2. 等待任务终态。
  3. 检查 c 任务数量未增加。
- 预期：
  - 源任务 failed，错误码 NO_CANDIDATE_CONNECTED，phase=dispatch。
  - c 没有该任务，任务总数不变。

## ROUTE-004 fan3 两候选竞争时只执行一次

- ID：ROUTE-004
- 优先级：P0
- 类别：route
- 套件：regression、full
- 需求：REQ-ROUTE-02
- 目的：验证多个候选并发接受时仅一个获得任务，其余被明确拒绝，不重复执行。
- 前置条件：
  - fan3：a-b、a-c 双向关联；b、c 均接受 probe。
- 步骤：
  1. a 创建 probe 任务，maxHops=1。
  2. 等待终态并核对授予节点。
  3. 统计 b、c 的远端任务总数。
- 预期：
  - 源任务 succeeded，授予节点为 b 或 c 之一。
  - b、c 中恰有一个节点存在该远端任务且 succeeded。
  - b、c 远端任务总数为 1。

## ROUTE-005 远端执行失败时错误回传且不自动重试

- ID：ROUTE-005
- 优先级：P1
- 类别：route
- 套件：regression、full
- 需求：REQ-ROUTE-04
- 目的：验证远端执行失败时失败状态和错误被回传源节点，且源任务不会自动重试。
- 前置条件：
  - chain3：a-b、b-c 双向关联；c 接受 fail 工作流；a、b 不接受任何工作流。
- 步骤：
  1. 记录 a 的初始任务数量。
  2. a 创建 workflow=fail 的 network 任务。
  3. 等待终态并核对 a、c 的任务状态与错误码。
- 预期：
  - 源任务 failed，错误码 EXECUTION_FAILED。
  - c 的远端任务 failed 且错误码一致。
  - a 的任务总数只增加 1。

## ROUTE-006 六个 probe 并发时不串任务且记录时延

- ID：ROUTE-006
- 优先级：P1
- 类别：route
- 套件：full
- 需求：REQ-ROUTE-04
- 目的：验证多个 probe 任务并发时上下文互不串扰，结果与任务一一对应，并记录总耗时和 p95。
- 前置条件：
  - chain3：a-b、b-c 双向关联；仅 c 接受 probe。
- 步骤：
  1. 并发提交 6 个 probe 任务，probeReply 各不相同。
  2. 等待全部终态，逐任务核对摘要。
  3. 核对 c 的远端任务数量与内容，记录时延指标。
- 预期：
  - 6 个源任务全部 succeeded 且摘要与各自 probeReply 一致。
  - c 恰好有 6 个对应远端任务且内容正确。
- 备注：指标仅记录实际测量值，不构成产品验收阈值。

## ROUTE-007 无本机执行器时自动转发到 stub 节点

- ID：ROUTE-007
- 优先级：P0
- 类别：route
- 套件：regression、full
- 需求：REQ-WORK-01、REQ-ROUTE-04
- 目的：验证通用 work 在本机无执行器时自动转发到有 stub 执行器的节点，并正确回传摘要和产物。
- 前置条件：
  - chain3：a-b、b-c 双向关联；a、b 无 workRunner；c 启用 LAB_STUB_WORK_RUNNER stub。
- 步骤：
  1. a 仅提交标题与描述（默认 workflow=work，不显式 mode）。
  2. 等待终态并核对自动转发、授予、摘要与产物。
  3. 经 a 的节点端口下载产物并逐字节比对。
- 预期：
  - 源任务 succeeded，模式转为 network，被授予 c。
  - 摘要含 stub-work-runner 标记，产物内容等于 stub-work-runner:<taskId>。
  - b 无该任务记录。
- 备注：本用例 workRunner 为测试 stub，仅验证通用 work 的自动路由与产物回传链路，不是 DSH Agent 真实执行。

## FILE-001 中文文本附件经 file-echo 正确往返

- ID：FILE-001
- 优先级：P0
- 类别：file
- 套件：smoke、regression、full
- 需求：REQ-FILE-01
- 目的：验证中文文件名和内容的附件经 file-echo 往返后字节和 SHA-256 一致，且下载路由可取回。
- 前置条件：
  - chain3：a-b、b-c 双向关联；仅 c 接受 file-echo。
- 步骤：
  1. a 创建带中文附件的 file-echo network 任务。
  2. 等待终态并核对输出产物元数据。
  3. 经 a 的节点端口下载产物并逐字节比对。
- 预期：
  - 源任务 succeeded，输出产物名称/大小/sha256 与输入一致。
  - b 无任务；c 的远端任务含正确输出产物。
  - 下载路由取回内容与输入逐字节一致。

## FILE-002 文件边界负载与 Range 下载

- ID：FILE-002
- 优先级：P1
- 类别：file
- 套件：full
- 需求：REQ-FILE-01
- 目的：验证空文件、1 字节、1MiB 随机二进制和 Unicode 文件名的回显边界，以及 Range、HEAD 下载。
- 前置条件：
  - chain3：a-b、b-c 双向关联；仅 c 接受 file-echo。
- 步骤：
  1. a 创建一个携带 4 个附件的 file-echo network 任务。
  2. 逐附件核对输出大小、sha256 与下载内容。
  3. 对 1MiB 输出执行 Range 前缀/后缀、非法 Range、越界 Range 与 HEAD 检查。
- 预期：
  - 四类附件输出均与输入逐字节一致。
  - bytes=0-99 返回 206 与正确 content-range；bytes=-50 返回 206 后缀内容。
  - 非法 Range 与越界 Range 返回 416；HEAD 返回 200 与正确 content-length。
- 备注：若空文件或某边界触发真实产品缺陷，保留用例并如实报告失败证据。

## AUTH-001 未授权节点请求被拒绝

- ID：AUTH-001
- 优先级：P0
- 类别：auth
- 套件：smoke、regression、full
- 需求：REQ-AUTH-01
- 目的：验证未授权节点请求在读取业务内容前被拒绝，且响应不会泄露凭据或内部错误。
- 前置条件：
  - 创建 a、b 两个节点（不关联）。
- 步骤：
  1. 经 b 的宿主机发布端口请求 identity：无凭据、随机错误 Bearer、b 对端的互联口令。
  2. 用错误互联口令向 b 发起 peers/join。
  3. 核对状态码、错误码与安全头。
- 预期：
  - 所有未授权请求均 401 且错误码 NODE_AUTH_INVALID。
  - 401 响应带 x-content-type-options: nosniff 与 cache-control: no-store。
  - 断言详情不回显任何有效凭据。

## AUTH-002 请求体限制与错误 JSON 处理

- ID：AUTH-002
- 优先级：P1
- 类别：auth
- 套件：full
- 需求：REQ-AUTH-02
- 目的：验证有效互联凭据下的请求体大小限制和错误 JSON 处理，且不产生 peer 记录。
- 前置条件：
  - 创建 b 节点；互联口令仅保存在驱动进程内存中。
- 步骤：
  1. 用 b 的有效互联口令发送超过 1MiB 的 peers/join JSON。
  2. 用同一凭据发送非法 JSON。
  3. 核对状态码、错误码、peer 数量与响应文本。
- 预期：
  - 超大请求体返回 413 且错误码 BODY_TOO_LARGE。
  - 非法 JSON 返回 400 且错误码 BAD_JSON。
  - b 的 peers 保持为空；响应文本不含互联口令原值。

## STATE-001 容器重启后身份、凭据与任务保留

- ID：STATE-001
- 优先级：P0
- 类别：state
- 套件：smoke、regression、full
- 需求：REQ-STATE-01
- 目的：验证节点容器重启后身份、互联凭据、peers 和历史任务仍从数据卷恢复。
- 前置条件：
  - chain3：a-b、b-c 双向关联；c 接受 probe。
- 步骤：
  1. 创建并等待首个 probe 成功，记录 c 的身份与 peers。
  2. podman restart c 并等待控制面恢复。
  3. 核对 nodeId、互联口令、peers、历史远端任务。
  4. reconnectPeers 后提交新 probe。
- 预期：
  - 重启后 c 的 nodeId 与互联口令不变。
  - c 的 peers（含对 b 的双向凭据）与历史远端任务保留。
  - 重连后新 probe 成功且摘要正确。

## FAULT-001 执行节点暂停时结构化失败并恢复

- ID：FAULT-001
- 优先级：P1
- 类别：fault
- 套件：full
- 需求：REQ-FAULT-01
- 目的：验证候选节点不可用时任务在邀请超时后结构化失败，恢复后可继续执行。
- 前置条件：
  - chain3：a-b、b-c 双向关联；c 接受 probe。
- 步骤：
  1. 基线 probe 成功。
  2. podman pause c 后提交短 offerTtlMs 的 probe。
  3. 核对源任务失败与 c 无远端任务；unpause 并等待恢复后再次 probe。
- 预期：
  - 暂停期任务 failed 且错误码 NO_CANDIDATE_CONNECTED。
  - 恢复后 c 没有该远端任务。
  - 恢复后新 probe 成功。
- 备注：本用例以暂停容器（cgroup freezer）模拟节点不可用，不等同于网络包级丢包。

## FAULT-002 中间节点断网时结构化失败并重连恢复

- ID：FAULT-002
- 优先级：P1
- 类别：fault
- 套件：full
- 需求：REQ-FAULT-02
- 目的：验证仅有 a-b 关联的链式拓扑中，中间节点断网会阻断到 c 的邀请，恢复并重连后路由继续工作。
- 前置条件：
  - chain3：a-b、b-c 双向关联；c 接受 probe；断网前不执行为 a 建立 c 直达 peer 的多跳任务。
- 步骤：
  1. 确认 a 只关联 b，b 同时关联 a 与 c。
  2. podman network disconnect b 后提交短 offerTtlMs 的 probe。
  3. 将 b 重新接入网络（必要时 restart 恢复端口发布）并重连 peers。
  4. 提交新 probe 验证 A-B-C 链路恢复。
- 预期：
  - 断网前 a 没有到 c 的动态直达 peer。
  - 断网期任务 failed 且错误码 NO_CANDIDATE_CONNECTED。
  - c 没有断网期任务。
  - 恢复后新 probe 成功。
- 备注：成功的多跳 probe 会让 a 动态学得 c 直达 peer；断网前先跑 A-B-C 会绕过 b，测得的不是中间节点断网。
- 备注：Podman 网络断开同时失效 DNS 别名与宿主机端口转发；若恢复后控制端口不可达，用例会自动 restart 节点容器以重建端口发布，并在 driver.log 记录。
