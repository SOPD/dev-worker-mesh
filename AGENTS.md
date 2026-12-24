# AGENTS.md · dev-worker-mesh

## 模型分工

本仓库遵守 `~/.dsh/AGENTS.md` 的根代理“执行先委派”硬规则。下面的开发流程只规定交付标准，不改变主模型与子代理分工：实现、重构、测试、排错及代码/资料调研默认交子代理，主模型只做需求、方案、工单拆分、验收和接管修复；只有用户当次明确要求主模型亲自执行时例外。

本仓库是 **dev-worker-mesh** 项目，以 **dsh-dev-worker-mesh** 插件为当前实现基础。当前已实现单端口节点任务服务、UUID 任务目录、缺省通用任务的本机优先执行与自动节点转发、DSH Agent 通用执行器、接收节点任务可见、动态节点、多跳任务邀请、直连源节点接受与产物回传；节点协议使用节点互联口令和任务临时凭据鉴权，但不提供传输加密。真实多主机部署、节点传输加密和更多外部动作属于后续范围，不要把未实现能力描述成现有能力。

## 目录地图

```text
index.js             DSH Host 入口：工具、RPC、注入与插件生命周期
client.js            DSH Web 设置/主面板界面
lib/node-service.mjs  节点任务核心：任务目录、通用任务自动路由、接收远端任务、节点记录、邀请转发与直连回源
lib/dsh-work-runner.mjs DSH Agent 通用执行器：standard preset、任务工作区、时间/取消控制、交付物收集与摘要脱敏
lib/node-configuration.mjs 节点配置、资源、授权与工作流生命周期
lib/node-http.mjs     单端口人工/节点 HTTP 路由、任务文件响应
lib/node-tools.mjs    DSH 节点任务工具定义（提交只需标题与描述）
lib/source.mjs        触发来源标签
lib/task-center.mjs   节点任务读模型：列表、详情与受信文件解析
lib/web-server.mjs    单端口人工网页服务、登录与任务读接口
lib/web-assets.mjs    任务中心页面资源加载
lib/web/              不依赖构建步骤的任务中心 HTML/CSS/JS 资源
lib/dsh-models.mjs    DSH 模型目录、探测与工作流草稿
lib/credential-store.mjs DSH 凭据存取适配
lib/util.mjs          路径与 JSON 工具
locale/              插件文案
test/                插件自动化测试
docs/DETAIL.md       插件行为概览
docs/DESIGN.md  dev-worker-mesh 当前实现架构基线
specs/               当前生效需求规格，领域为 dev-worker-mesh
workstreams/         专项工作交接；WS-001 至 WS-006
tools/workflow/      仓库工作流校验器与测试
```

运行数据、工作区、派生依赖和凭据不进入仓库：节点配置与节点任务位于 DSH 数据目录的 `dsh-dev-worker-mesh/node/`，凭据由 DSH 凭据服务保存。

## 常用命令

```bash
npm test                       # 插件自动化测试
npm run verify:workflow        # 校验规格与专项资料、INDEX 一致性
npm run workstreams:index      # 重新生成 workstreams/INDEX.md
npm run test:workflow          # 工作流校验器测试
npm run verify                 # 工作流校验 + 工作流测试 + 插件测试
```

当前插件没有第三方运行时依赖；新增依赖前先确认确有必要。插件是 DSH Bundle，不修改 DSH 核心。开发期不要求兼容旧版本数据或旧接口，也不写迁移/兼容胶水代码；遇到不兼容的格式变更时，可以直接删除旧运行数据与派生状态并全量重新初始化。删除前确认目标位于运行数据目录内，不把运行数据或备份放入仓库。

## 开发工作流

1. 需求先确认设计与边界；涉及未决产品决策时停在方案确认，不擅自编码。
2. 在 `specs/dev-worker-mesh/requirements/REQ-YYYYMMDD-NNN-<slug>.md` 写当前态需求规格；一项明确业务需求对应一份 REQ。结构、章节顺序和风险分级见 `specs/README.md`。
3. 行为变更先写红灯测试并确认预期失败，再做最小实现并清理被替换路径。
4. 针对受影响能力跑测试；工作流变更跑 `npm run verify:workflow` 与 `npm run test:workflow`。真实 DSH/QQ/网页运行时变更还要在可用环境完成真实验收，不能用 mock 代替并宣称已验证。
5. 实施过程更新对应专项的 `README.md` 状态、下一步、恢复条件与交接记录，并运行 `npm run workstreams:index`；过程记录不写入 REQ。

## 规格与专项规则

- `specs/<domain>/README.md` 索引本领域全部 REQ；REQ 只写当前需求、设计、实现、测试与验收契约，不写迁移说明、历史实现、红绿灯日志或实际验收结果。
- 每个 REQ 固定七章：业务需求、领域分析、产品需求、测试项目、测试用例、实现方案、验证与验收。
- 标准需求列出 `PR-n`、`TI-n`、`TC-n`，并让每个 TC 绑定仓库内真实测试文件；纯 UI/小修可用 `light`，仍保留七章与已验证测试引用。
- `workstreams/WS-NNN-<english-slug>-<中文业务名>/` 只包含一个 `README.md`；状态放在 frontmatter，不靠改名。关联需求写在 `requirements`，开放决策与下一步写清楚，供新会话直接恢复。
- `WS-001` 已验收，关联 REQ-20261222-001 与 REQ-20261222-002；`WS-002` 关联统一任务中心的 REQ-20261223-003；`WS-005` 关联节点互联口令、节点关联和任务临时凭据的 REQ-20261223-007；`WS-006` 关联无类型自动任务的 REQ-20261224-008。后续扩展先新增 REQ，再更新专项状态。

## 安全与数据边界

- Git/BUG/动作令牌只通过 DSH 凭据服务或本机 DSH 凭据文件保存；不得进入仓库、流程状态、任务快照、报告、日志、前端回显或 Worker 提示。
- 远端写入、推送、建 MR、合并、部署默认关闭，不能因为任务来自 Mesh 或渠道已允许而自动放开。
- 通用 work worker 在节点本机无人值守运行并具备节点用户权限（danger-full-access、无审批）；当前无强制动作白名单，只以提示约束不 push、不建 MR、不合并不部署。增加或验证这类动作前要有独立 REQ 与防护。
- 外部 Web 反馈页口令、会话 Cookie 与凭据不得写入源码、测试夹具或文档；测试使用临时目录和假服务。
- 节点协议使用节点互联口令、节点关联凭据和任务临时凭据鉴权，仍不提供传输加密，按可信局域网或 VPN 处理；人工入口使用独立访问口令。
- 不要在仓库中放置 `node_modules/`、运行时 `state.json`、工作区、任务产物、日志或临时校验文件。

## Git

- 新仓库默认分支 `main`，独立历史，无远程；只有用户明确要求后才添加远程或推送。
- 提交保持聚焦，不把旧项目资料或运行数据带入仓库；不重写已推送历史。
