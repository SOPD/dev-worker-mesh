import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateSpecs, validateWorkflow, validateWorkstreams, writeWorkstreamsIndex } from './verify-workflow.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function write(root, relative, content) {
  const target = path.join(root, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
  return target
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dev-worker-mesh-workflow-'))
  write(root, 'specs/README.md', '# specs\n')
  write(root, 'specs/dev-worker-mesh/README.md', '# dev-worker-mesh\n\n当前尚无已定稿的 REQ。\n')
  write(root, 'workstreams/WS-001-demo-演示工作/README.md', `---
id: WS-001
name: demo
zhName: 演示工作
status: proposed
priority: P2
domains:
  - dev-worker-mesh
requirements: []
related: []
blockedBy: []
nextAction: 确认需求后编写规格
resumeCondition: ''
updatedAt: 2026-12-22
---

# [待立项] 演示工作（demo）

## 目标与范围

验证工作流校验器。

## 当前状态

- 未开始。

## 交接记录

- 2026-12-22：初始化。
`)
  return root
}

test('当前仓库工作流与需求索引完整且通过校验', () => {
  const result = validateWorkflow(ROOT)
  assert.deepEqual(result.errors, [])
  assert.equal(result.workstreams, 7)
  assert.ok(result.requirements >= 8)
})

test('合法专项与需求链路通过；缺测试文件或 INDEX 不一致会失败', t => {
  const root = makeFixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  write(root, 'test/demo.test.mjs', "import test from 'node:test'\n")
  const reqFile = write(root, 'specs/dev-worker-mesh/requirements/REQ-20261222-001-demo.md', `---
id: REQ-20261222-001
title: 演示需求
domain: dev-worker-mesh
mode: light
type: feature
status: planned
realAcceptanceRequired: false
workstream: WS-001
---

# 演示需求

## 业务需求

演示规格链。

## 领域分析

不适用：演示夹具。

## 产品需求

- PR-1：记录并展示来源。

## 测试项目

| TI | 来源 PR | 验证目标 | 类型 | 主测试层 |
| --- | --- | --- | --- | --- |
| TI-1 | PR-1 | 来源记录正确 | 正常 | 单测 |

## 测试用例

| TC | 来源 TI/PR | Given / When / Then | 对应测试文件 |
| --- | --- | --- | --- |
| TC-1 | TI-1 | Given 一个来源 When 记录 Then 可展示 | test/demo.test.mjs |

## 实现方案

由演示测试文件覆盖。

## 验证与验收

运行 npm test。
`)
  write(root, 'specs/dev-worker-mesh/README.md', '# dev-worker-mesh\n\n当前尚无已定稿的 REQ。\n\nREQ-20261222-001\n')
  const indexResult = writeWorkstreamsIndex(root)
  assert.deepEqual(indexResult.errors, [])
  assert.deepEqual(validateWorkstreams(root).errors, [])
  assert.deepEqual(validateSpecs(root).errors, [])
  assert.deepEqual(validateWorkflow(root).errors, [])

  fs.writeFileSync(reqFile, fs.readFileSync(reqFile, 'utf8').replace('test/demo.test.mjs', 'test/missing.test.mjs'), 'utf8')
  assert.match(validateSpecs(root).errors.join('\n'), /测试文件不存在：test\/missing\.test\.mjs/)

  fs.appendFileSync(path.join(root, 'workstreams', 'INDEX.md'), '\n手工修改\n', 'utf8')
  assert.match(validateWorkstreams(root).errors.join('\n'), /INDEX\.md 与专项元数据不一致/)
})
