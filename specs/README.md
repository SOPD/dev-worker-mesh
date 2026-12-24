# dev-worker-mesh 需求规格工作流

本目录保存 dev-worker-mesh 项目当前生效的业务需求与实现契约。一项明确业务需求对应一份 `REQ-YYYYMMDD-NNN-<slug>.md`；从业务需求、领域分析、产品需求、测试项目、测试用例到实现方案和验证都在同一份文档中。

REQ 只描述当前生效的系统。设计讨论、被替换实现、迁移说明、红绿灯日志、实际结果与验收过程写到提交、workstream 或文档中，不写入 REQ。字段、命令和实现细节以代码为准，不在规格里复制。

## 领域

| 领域 | 负责范围 | 入口 |
| --- | --- | --- |
| dev-worker-mesh | dsh-dev-worker-mesh 插件现有单机能力，以及后续确认的 Mesh 组网、能力发现、跨节点调度与产物交付 | [dev-worker-mesh](./dev-worker-mesh/README.md) |

新增领域时创建 `specs/<domain>/README.md`，并在此表登记；领域名使用小写字母、数字和连字符。

## 目录约定

```text
specs/
  README.md
  dev-worker-mesh/
    README.md
    requirements/
      REQ-YYYYMMDD-NNN-<slug>.md
    adr/                              # 确需记录的不可逆决策
```

初始时 `specs/dev-worker-mesh/README.md` 索引为空；Mesh 方案确认后再创建首份 REQ，不把草稿或未确认决策写成现行规则。

## REQ 结构

### frontmatter

```yaml
---
id: REQ-YYYYMMDD-NNN
title: 一句话业务需求
domain: dev-worker-mesh
mode: standard            # standard | light
type: feature             # feature | fix | refactor
status: draft             # draft | planned | implementing | verified
realAcceptanceRequired: true
workstream: WS-001        # 可选，关联专项 ID
---
```

- 文件名以 REQ id 开头，后接小写短横线 slug；
- `realAcceptanceRequired` 使用 `true` 或 `false`；
- `workstream` 可选，出现时必须指向存在的专项。

### 固定七章（按顺序）

1. **业务需求**：目标、成功标准、范围与边界、约束。
2. **领域分析**：限界上下文、统一语言、对象/职责、规则与不变量、关键流程；`light` 可写“不适用：原因”。
3. **产品需求**：以 `PR-n` 列出角色、场景、可感知行为、边界与失败反馈。
4. **测试项目**：表格列为 `TI | 来源 PR | 验证目标 | 类型 | 主测试层`。
5. **测试用例**：表格列为 `TC | 来源 TI/PR | Given / When / Then | 对应测试文件`。每个 TC 必须引用仓库内真实存在的测试文件（如 `test/example.test.mjs` 或 `tools/workflow/...test.mjs`）。
6. **实现方案**：当前模块、调用链、数据/契约、上下游影响、不包含范围。
7. **验证与验收**：自动化命令、回归项、真实环境验收条件与通过标准。

`standard` 用于领域规则、安全、数据语义、共享契约、跨节点或跨层行为；`light` 用于纯 UI 与小修。两种模式都必须有产品需求、测试项目、测试用例、实现方案与验证，并保持 PR → TI → TC → 测试文件链路闭合。

## 开发流程

1. 用户提出需求，先调研现状、比较方案并确认设计；未决决策不进入实现。
2. 在本目录为对应领域写或更新 REQ，定稿 PR/TI/TC 与实现方案。
3. 先写红灯测试并观察预期失败，再最小实现并删除被替换路径。
4. 跑受影响测试、`npm run verify:workflow` 与 `npm run test:workflow`；行为运行时变更按需在真实 DSH/QQ/网页环境验收。
5. 更新专项交接状态；REQ 保持当前态。

## 验证

```bash
npm run verify:workflow     # specs 结构、七章顺序、PR→TI→TC→测试文件、workstreams 与 INDEX
npm run workstreams:index   # 重新生成 workstreams/INDEX.md
npm run test:workflow       # 校验器自身测试
```

校验器不代替真实环境验收；没有运行过的验证不得写成已通过。
