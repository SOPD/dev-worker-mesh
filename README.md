# dev-worker-mesh

**dev-worker-mesh** 是一套运行在 DSH（DeepSeek Harness）中的节点任务插件。当前插件提供单端口节点任务服务、UUID 任务目录、通用任务的本机优先执行与自动节点转发、DSH Agent 通用执行器、接收节点任务可见、动态直连节点、多跳任务邀请、节点关联与任务临时凭据、节点配置。源码仓库：`https://github.com/SOPD/dev-worker-mesh`。

## 前置条件

- 已安装 DeepSeek Harness（DSH）。本插件在 `package.json` 中声明 `engines.dsh >=0.3.0-rc.4`，DSH 会拒绝不满足该范围的版本。
- 插件没有第三方运行时依赖，安装时不需要额外构建。
- 从 GitHub 安装需要本机能访问 `github.com`；DSH 安装前会用 `git ls-remote` 检查仓库连通性（默认 5 秒时限，只影响这次检查）。网络受限时可改用本地 tarball 或镜像。

## 安装

以下任一方式都把组合包 `dsh-dev-worker-mesh` 安装进你的 DSH profile（以 `github:SOPD/dev-worker-mesh` 为安装规格，完整地址 `https://github.com/SOPD/dev-worker-mesh` 等价）：

**方式一：图形界面**

1. 打开 Web 或桌面侧边栏的 **插件**（Plugins）页，也可从 **设置 → 插件** 进入。
2. 点击 **添加插件**（Add plugin），输入 `github:SOPD/dev-worker-mesh` 并回车提交。
3. 等待安装输出完成，在已安装列表中找到 `dsh-dev-worker-mesh` 并启用。

**方式二：命令行**

```bash
dsh plugin --profile <profile 名> add github:SOPD/dev-worker-mesh
```

**方式三：在 DSH 会话中让 AI 安装**

对会话 AI 说明：用 `plugin_manager` 工具的 `install_bundle` 动作安装 `github:SOPD/dev-worker-mesh`。

安装后按 DSH 提示重载或重启；DSH 主面板应出现“任务中心”“节点配置”“工作流配置”三个页签。卸载用 `dsh plugin --profile <profile 名> remove dsh-dev-worker-mesh` 或在插件页移除。

### 从源码安装（开发）

```bash
git clone https://github.com/SOPD/dev-worker-mesh.git
cd dev-worker-mesh
npm test
dsh plugin --profile <profile 名> add <dev-worker-mesh 目录的绝对路径>
```

## 当前实现

### 节点任务核心

- 一个节点只启动一个 `NodeService` 和一个 HTTP 端口；
- 每个任务在 `tasks/<UUID>/` 下拥有 `task.json`、`state.json`、`input/`、`output/`、`workspace/` 和 `tmp/`；
- 普通任务缺省为通用 `work` 任务，只需要标题和描述，不需要选择 local/network 或工作流类型；`probe`、`file-echo` 保留为内部验证能力；
- 节点通过 DSH standard preset Agent 在隔离工作区执行通用任务；本机明确不能完成（`CANNOT_COMPLETE`）或没有执行器时，自动转发给已关联节点；能完成的本机/节点执行后回传摘要和产物；
- 启用后自动在 DSH 数据目录的 `dsh-dev-worker-mesh/workspace` 创建独立 DWMWorkspace 工作区，mesh 节点任务会话自动归组到该工作区（仅侧栏分组；实际 cwd 仍为每任务隔离目录；不修改全局默认工作区、既有工作区与 QQBOT 配置）；
- 统一任务中心按任务号查看状态、结果和文件，支持 Range 下载；
- 人工上传/下载使用任务文件接口，文件不能通过任意路径访问；
- 节点配置默认监听 `127.0.0.1:8657` 并生成访问口令；本机直接回环访问免口令，其他来源使用口令或会话；
- 节点配置页提供“节点互联”：显示本节点访问地址与互联口令，可添加、测试、重连和移除关联节点；节点协议按互联口令、关联凭据和任务临时凭据鉴权，但不提供传输加密，仍按可信局域网或 VPN 处理。

### 动态节点协作

- 节点保存直接邻居并在启动后尝试重连；
- 动态建链和手工配置使用同一种节点记录；
- 任务邀请携带源节点、时间、截止时间、最大跳数和转发包装；
- 中间节点只做去重、过期检查、跳数控制和转发，不拆任务、不代接受、不汇总；
- 候选节点必须直接连接源节点，源节点只授予一个候选；
- 执行节点直接向源节点上传产物并提交结果；产物不经过中间节点；
- 默认不自动重试已授予失败任务，由用户或会话 AI 决定后续。
- 通用任务请求携带节点配置中的 Git 仓库地址（不含凭据）；接收节点自己配置的 Git 仓库也会合并提供给 worker。接收节点完成的任务写入本机 `remote/<sourceNodeId>/<taskId>/`，并出现在该节点的任务中心；
- 接收任务标记“接收的远端任务”、来源节点和执行位置；源节点本地能够完成时不广播，无候选接单时以结构化失败结束。

### 入口与任务提交

- DSH 工具：`dev_worker_task_submit`、`dev_worker_task_status`、`dev_worker_peer_add`；`dev_worker_task_submit` 只要求 `title` 与 `description`；
- QQ/IM 网关可识别“发起一次 dev-worker 探测”并创建探针任务；
- 同一端口提供 `/`、`/tasks`、`/tasks/:id` 统一任务中心与任务 API；
- 网页端与 DSH 面板使用同一读契约，查看节点任务，支持搜索、状态筛选、详情与文件下载；
- DSH 面板顶层为“任务中心”“节点配置”“工作流配置”三个页签，任务中心默认打开；任务中心顶部提供标题/描述提交表单并标注接收的远端任务；
- 节点配置管理模型、工作区、资源和授权上限，保存、自检、应用分开；模型失败只诊断不静默回退；
- 可选高级工作流在独立“工作流配置”页签中管理（草稿、资源/动作、自检、发布及可选的按已发布工作流执行）；工作流只是名称、说明、资源范围与权限申请的可复用定义，没有任务类型或执行模板；执行统一走节点通用 DSH Agent work 执行器，只使用工作流选中的资源，只在当前节点本地执行、不自动转发；权限求交与自检用于检查、发布和准入，执行器没有强制动作白名单、写入类动作只以提示约束；它不是普通任务的前置，普通任务表单仍只填标题/描述，不出现工作流类型选择；
- 旧单机修 BUG 流水线、旧 BF 任务记录和旧网页反馈提交已整体删除，不做迁移或兼容。

## 快速开始

1. 安装并启用插件（见上），打开 DSH 主面板的“节点配置”页签，确认模型自检通过、监听已应用（默认 `127.0.0.1:8657`，首次生成访问口令）。
2. 在“任务中心”顶部表单填写任务名称和描述提交；或在会话中调用 `dev_worker_task_submit`，只传 `title` 与 `description`。节点先在本机用 DSH Agent 执行，本机做不了时自动转发给已关联节点。
3. 多机协作：在双方“节点配置 → 节点互联”中，用**对方**的节点地址和互联口令发起关联，只需一方发起；之后“测试连接”确认在线。跨电脑互联需把监听地址改为局域网 IP 或 `0.0.0.0` 并放行防火墙端口。
4. 用 `dev_worker_task_status` 按任务 UUID 查看状态、结果与产物文件。

## 常用命令

```bash
npm test                       # 插件自动化测试
```

## 数据与边界

运行数据位于 DSH 数据目录的 `dsh-dev-worker-mesh/node/`；DWMWorkspace 工作区的主目录位于 DSH 数据目录的 `dsh-dev-worker-mesh/workspace/`，与 `node/` 运行数据分离，插件启动时自动创建并保持幂等。凭据由 DSH 凭据服务保存，不进入仓库、任务记录、报告或节点消息。

当前不提供：节点传输加密、多跳结果中继、中间节点拆任务、全局能力目录、每任务独立服务端口和独立于 DSH 的守护进程。通用任务由节点上的 DSH Agent 执行，实际能否完成取决于该节点的系统、工具链和可访问仓库；失败与结果以任务记录为准。

安全边界：通用任务 worker 在节点本机以 DSH standard preset 运行，为无人值守执行使用 danger-full-access 且取消审批，等价于节点用户的文件与命令权限；当前只通过提示禁止 push、创建 MR、合并、部署和修改节点配置，不是强沙箱。只应关联可信节点并提交可信任务。

## 许可证

本项目以 MIT 许可证发布，详见仓库根目录 [LICENSE](LICENSE) 文件。
