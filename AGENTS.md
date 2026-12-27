# AGENTS.md · dev-worker-mesh

本仓库是 **dev-worker-mesh** 项目，以 **dsh-dev-worker-mesh** 插件为当前实现基础。当前已实现单端口节点任务服务、UUID 任务目录、缺省通用任务的本机轻量适配推断与固定广播（广播目标为全部有地址的关联节点减去路由历史，无最大跳数）、工作流匹配提示标志、DSH Agent 通用执行器与插件提示简报、接收节点任务可见、动态节点、多跳任务邀请、直连源节点接受与产物回传、统一过期/遴选时间、任务会话 DWMWorkspace 归组；节点协议使用节点互联口令、节点关联凭据和任务临时凭据鉴权，但不提供传输加密。真实多主机部署、节点传输加密和更多外部动作属于后续范围，不要把未实现能力描述成现有能力。

## 目录地图

```text
index.js                 DSH Host 入口：工具、RPC、注入与插件生命周期
client.js                DSH Web 设置/主面板界面
lib/node-service.mjs     节点任务核心：任务目录、固定广播/路由历史、遴选与统一过期、轻量推断钩子、接收远端任务与直连回源
lib/dsh-work-runner.mjs  DSH Agent 通用执行器：standard preset、插件简报注入、任务工作区、时间/取消控制、交付物收集与摘要脱敏
lib/dsh-fit-assessor.mjs 单轮无工具的轻量本机适配推断适配器（DSH LLM stream）
lib/mesh-briefing.mjs    协作网络术语与 worker 插件简报格式化（单一代码源）
lib/dwm-workspace.mjs    DWMWorkspace 工作区：就绪后幂等创建、复用与任务会话归组
lib/node-configuration.mjs 节点配置、资源、授权与工作流生命周期
lib/node-http.mjs        单端口人工/节点 HTTP 路由、任务文件响应
lib/node-tools.mjs       DSH 节点任务工具定义（提交只需标题与描述）
lib/source.mjs           触发来源标签
lib/task-center.mjs      节点任务读模型：列表、详情与受信文件解析
lib/web-server.mjs       单端口人工网页服务、登录与任务读接口
lib/web-assets.mjs       任务中心页面资源加载
lib/web/                 不依赖构建步骤的任务中心 HTML/CSS/JS 资源
lib/dsh-models.mjs       DSH 模型目录、探测与工作流草稿
lib/credential-store.mjs DSH 凭据存取适配
lib/util.mjs             路径与 JSON 工具
locale/                  插件文案
test/                    插件自动化测试
docs/DETAIL.md           插件行为概览
specs/                   项目规格；约定见 specs/README.md
```

运行数据、工作区、派生依赖和凭据不进入仓库：节点配置与节点任务位于 DSH 数据目录的 `dsh-dev-worker-mesh/node/`，DWMWorkspace 工作区位于 `dsh-dev-worker-mesh/workspace/`，凭据由 DSH 凭据服务保存。

## 常用命令

```bash
npm test                 # 插件自动化测试
```

当前插件没有第三方运行时依赖；新增依赖前先确认确有必要。插件是 DSH Bundle，不修改 DSH 核心。开发期不要求兼容旧版本数据或旧接口，也不写迁移/兼容胶水代码；遇到不兼容的格式变更时，可以直接删除旧运行数据与派生状态并全量重新初始化。删除前确认目标位于运行数据目录内，不把运行数据或备份放入仓库。

## 基本开发规则

- 设定计划后，先带着质疑审视其合理性与可行性，再执行。
- 完成新功能或功能变更后，清理被替换的路径、冗余和死代码。
- 代码中不写注释；用清晰的命名和结构表达意图。
- 诚实约束：不得把未运行的验证写成通过；不把未实现能力描述成现有能力。

## 安全与数据边界

- Git/BUG/动作令牌只通过 DSH 凭据服务或本机 DSH 凭据文件保存；不得进入仓库、流程状态、任务快照、报告、日志、前端回显或 Worker 提示。
- 远端写入、推送、建 MR、合并、部署默认关闭，不能因为任务来自 Mesh 或渠道已允许而自动放开。
- 通用 work worker 在节点本机无人值守运行并具备节点用户权限（danger-full-access、无审批）；当前无强制动作白名单，只以提示约束不 push、不建 MR、不合并不部署。增加或验证这类动作前，先有防护设计并实测。
- 网页登录口令、会话 Cookie 与凭据不得写入源码、测试夹具或文档；测试使用临时目录和假服务。
- 节点协议使用节点互联口令、节点关联凭据和任务临时凭据鉴权，仍不提供传输加密，按可信局域网或 VPN 处理；人工入口使用独立访问口令。
- 不要在仓库中放置 `node_modules/`、运行时 `state.json`、工作区、任务产物、日志或临时校验文件。
- 轻量适配推断只向 DSH LLM 服务发送任务与本机安全能力摘要，不得携带凭据、凭据引用、口令或网络地址；摘要来自 applied 配置，不进入任务快照或 offer。`workflowMatched` 是提示/展示标志，当前不是代码级硬拦截。

## Git

- 新仓库默认分支 `main`，独立历史，无远程；只有用户明确要求后才添加远程或推送。
- 提交保持聚焦，不把旧项目资料或运行数据带入仓库；不重写已推送历史。
