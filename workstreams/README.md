# 专项工作交接

本目录保存跨多个步骤、需要独立排期或跨会话恢复的专项工作。专项只记录目标、关联需求、状态、下一步与交接，不复制 `specs/` 的现行规则，也不存放验收日志。

## 目录约定

```text
workstreams/
  INDEX.md                          # 由 npm run workstreams:index 生成
  TEMPLATE/README.md                # 模板，不计入专项
  WS-NNN-<english-slug>-<中文业务名>/
    README.md                       # frontmatter + 目标/状态/交接
```

- 目录名必须等于 `${id}-${name}-${zhName}`；状态用 frontmatter 表达，不改目录名；
- 每个专项目录只包含一个 `README.md`；
- 同一时间允许多个 `active` 专项；通过 `nextAction` / `resumeCondition` 交接；
- 新会话先读 `INDEX.md`，再读目标专项的 `README.md`，需要规格时经 `requirements` 进入 REQ，不依赖旧会话历史。

## frontmatter 字段

```yaml
---
id: WS-001
name: english-slug
zhName: 中文业务名
status: proposed
priority: P1
domains:
  - dev-worker-mesh
requirements: []
related: []
blockedBy: []
nextAction: 下一步具体动作
resumeCondition: ''
updatedAt: 2026-12-22
---
```

状态取值：`proposed`、`active`、`paused`、`blocked`、`review`、`accepted`、`cancelled`。优先级为 `P0`–`P3`。

## 当前专项

当前专项及状态以 [INDEX.md](INDEX.md) 为准；新会话先读索引，再进入目标专项的 README。

## 验证

```bash
npm run verify:workflow
npm run workstreams:index
```

`verify:workflow` 校验专项字段、目录命名、单文件约束、领域/需求引用、阻塞/关联专项、日期与 INDEX 一致性；`workstreams:index` 根据专项 README 重新生成索引。
