import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TASK_PROMPT_DEFAULT_LIMIT,
  TASK_PROMPT_HINT_LIMIT,
  TASK_PROMPT_INPUT_LIMIT,
  TASK_PROMPT_LABEL_LIMIT,
  TASK_PROMPT_PROMPT_LIMIT,
  normalizeTaskPromptTemplate,
} from '../lib/task-prompt-template.mjs'

test('任务提示词模板常量固定', () => {
  assert.equal(TASK_PROMPT_PROMPT_LIMIT, 8000)
  assert.equal(TASK_PROMPT_INPUT_LIMIT, 12)
  assert.equal(TASK_PROMPT_LABEL_LIMIT, 80)
  assert.equal(TASK_PROMPT_HINT_LIMIT, 200)
  assert.equal(TASK_PROMPT_DEFAULT_LIMIT, 500)
})

test('非对象输入归一为 null', () => {
  for (const value of [null, undefined, 'text', 7, true, [], [{ label: 'a' }]]) {
    assert.equal(normalizeTaskPromptTemplate(value), null, String(value))
  }
})

test('prompt 与提示词都为空时返回 null', () => {
  assert.equal(normalizeTaskPromptTemplate({}), null)
  assert.equal(normalizeTaskPromptTemplate({ prompt: '   ', inputs: [] }), null)
  assert.equal(normalizeTaskPromptTemplate({ prompt: '   ', inputs: [{ label: '' }, { label: '  ' }] }), null)
})

test('prompt 按 8000 截断且 trim', () => {
  const result = normalizeTaskPromptTemplate({ prompt: '  ' + 'p'.repeat(9000) + '  ' })
  assert.equal(result.inputs.length, 0)
  assert.equal(result.prompt.length, TASK_PROMPT_PROMPT_LIMIT)
  assert.equal(result.prompt, 'p'.repeat(TASK_PROMPT_PROMPT_LIMIT))
  assert.deepEqual(normalizeTaskPromptTemplate({ prompt: ' 文本 ' }), { prompt: '文本', inputs: [] })
  assert.deepEqual(normalizeTaskPromptTemplate({ prompt: 123 }), { prompt: '123', inputs: [] })
})

test('inputs 最多读取 12 项', () => {
  const inputs = Array.from({ length: 15 }, (_, index) => ({ label: `字段-${index}` }))
  const result = normalizeTaskPromptTemplate({ prompt: 'p', inputs })
  assert.equal(result.inputs.length, TASK_PROMPT_INPUT_LIMIT)
  assert.equal(result.inputs[0].label, '字段-0')
  assert.equal(result.inputs[11].label, '字段-11')
})

test('空标签丢弃、trim 后重复标签只留第一个', () => {
  const result = normalizeTaskPromptTemplate({
    prompt: 'p',
    inputs: [
      { label: '  branch  ', hint: '第一个' },
      { label: 'branch', hint: '重复应丢弃' },
      { label: '', hint: '空标签' },
      { label: '   ', hint: '空白标签' },
      '坏项',
      null,
      42,
      { hint: '无标签' },
      { label: 'mode' },
    ],
  })
  assert.deepEqual(result.inputs, [
    { label: 'branch', hint: '第一个', defaultValue: '', required: false },
    { label: 'mode', hint: '', defaultValue: '', required: false },
  ])
})

test('字段独立截断：label 80、hint 200、defaultValue 500', () => {
  const result = normalizeTaskPromptTemplate({
    prompt: 'p',
    inputs: [{ label: ' ' + 'l'.repeat(120) + ' ', hint: ' ' + 'h'.repeat(300) + ' ', defaultValue: ' ' + 'd'.repeat(700) + ' ' }],
  })
  assert.equal(result.inputs[0].label.length, TASK_PROMPT_LABEL_LIMIT)
  assert.equal(result.inputs[0].hint.length, TASK_PROMPT_HINT_LIMIT)
  assert.equal(result.inputs[0].defaultValue.length, TASK_PROMPT_DEFAULT_LIMIT)
})

test('前 80 字相同的 label 按截断后判重只留第一个', () => {
  const head = 'l'.repeat(TASK_PROMPT_LABEL_LIMIT)
  const result = normalizeTaskPromptTemplate({
    prompt: 'p',
    inputs: [
      { label: head + '-A', hint: '第一个' },
      { label: head + '-B', hint: '尾部不同但截断后同名应丢弃' },
      { label: '  ' + head + '  ', hint: 'trim 后同前缀也重复' },
      { label: '尾部', hint: '不重复' },
    ],
  })
  assert.deepEqual(result.inputs, [
    { label: head, hint: '第一个', defaultValue: '', required: false },
    { label: '尾部', hint: '不重复', defaultValue: '', required: false },
  ])
  assert.equal(new Set(result.inputs.map(item => item.label)).size, result.inputs.length)
  assert.deepEqual(Object.keys(result).sort(), ['inputs', 'prompt'])
  assert.deepEqual(Object.keys(result.inputs[0]).sort(), ['defaultValue', 'hint', 'label', 'required'])
  assert.equal(normalizeTaskPromptTemplate({ prompt: 'p', inputs: [{ label: '' }, { label: head + '-A' }] }).inputs.length, 1, '空标签仍丢弃')
})

test('defaultValue 兼容读取 default 字段', () => {
  assert.equal(normalizeTaskPromptTemplate({ prompt: 'p', inputs: [{ label: 'a', default: '甲' }] }).inputs[0].defaultValue, '甲')
  assert.equal(normalizeTaskPromptTemplate({ prompt: 'p', inputs: [{ label: 'a', defaultValue: '正', default: '旧' }] }).inputs[0].defaultValue, '正')
  assert.equal(normalizeTaskPromptTemplate({ prompt: 'p', inputs: [{ label: 'a', defaultValue: '', default: '旧' }] }).inputs[0].defaultValue, '', '空串不回落 default')
  assert.equal(normalizeTaskPromptTemplate({ prompt: 'p', inputs: [{ label: 'a' }] }).inputs[0].defaultValue, '')
})

test('required 只在严格 true 时为真', () => {
  const result = normalizeTaskPromptTemplate({
    prompt: 'p',
    inputs: [{ label: 'a', required: true }, { label: 'b', required: 'true' }, { label: 'c', required: 1 }, { label: 'd' }],
  })
  assert.deepEqual(result.inputs.map(item => item.required), [true, false, false, false])
})

test('输出只含归一字段且可重复归一', () => {
  const first = normalizeTaskPromptTemplate({ prompt: '模板', inputs: [{ label: 'a', default: 'x', required: true, extra: 'drop' }], extra: 'drop' })
  assert.deepEqual(first, { prompt: '模板', inputs: [{ label: 'a', hint: '', defaultValue: 'x', required: true }] })
  assert.deepEqual(Object.keys(first).sort(), ['inputs', 'prompt'])
  assert.deepEqual(Object.keys(first.inputs[0]).sort(), ['defaultValue', 'hint', 'label', 'required'])
  assert.deepEqual(normalizeTaskPromptTemplate(first), first)
})
