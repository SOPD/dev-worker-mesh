import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const readSource = () => readFile(new URL('../client.js', import.meta.url), 'utf8')

const loadTemplateHelpers = async () => {
  const source = await readSource()
  const start = source.indexOf('const TASK_TEMPLATE_INPUT_LIMIT')
  const end = source.indexOf('const DWM_ICON_NODES')
  assert.ok(start >= 0 && end > start, 'client.js 必须有任务提示词模板辅助函数区')
  const region = source.slice(start, end)
  const exported = vm.runInNewContext(region + '\n({ TASK_TEMPLATE_INPUT_LIMIT, TASK_DESCRIPTION_LIMIT, templateEditorDraft, normalizeTaskPromptTemplate, taskTemplateInputValues, composeTaskTemplateText, missingTaskTemplateInput, composeTaskDescription, taskDescriptionLengthError, taskCatalogKey })', vm.createContext({}))
  const plain = value => (typeof value === 'function' ? (...args) => JSON.parse(JSON.stringify(value(...args))) : value)
  return { source, region, ...Object.fromEntries(Object.entries(exported).map(([name, value]) => [name, plain(value)])) }
}

const taskCenterOf = source => source.slice(source.indexOf('function TaskCenterPanel'), source.indexOf('function NodeConfigurationPanel'))
const workflowOf = source => source.slice(source.indexOf('function WorkflowConfigurationPanel'), source.indexOf('function WorkflowRunPanel'))
const runPanelOf = source => source.slice(source.indexOf('function WorkflowRunPanel'), source.indexOf('function MainPanelView'))

test('模板渲染规则：值覆盖默认值、缺值用默认值、输入块与提示词块顺序与分隔', async () => {
  const { composeTaskTemplateText } = await loadTemplateHelpers()
  const template = {
    prompt: '  按交付物输出结论。  ',
    inputs: [
      { label: '仓库', hint: '', defaultValue: 'dev-worker-mesh', required: false },
      { label: '分支', hint: '', defaultValue: '', required: false },
      { label: '验收', hint: '', defaultValue: 'npm test', required: true },
      { label: '补充', hint: '', defaultValue: '', required: false },
    ],
  }
  assert.equal(
    composeTaskTemplateText(template, ['mesh-x', '  fix/a  ', '', '   ']),
    '任务输入：\n- 仓库：mesh-x\n- 分支：fix/a\n- 验收：npm test\n\n任务提示词：\n按交付物输出结论。',
    '用户值优先，空值回退默认值，无值项不出行，输入块在提示词块之前且用两个换行分隔',
  )
  assert.equal(composeTaskTemplateText(template, undefined), '任务输入：\n- 仓库：dev-worker-mesh\n- 验收：npm test\n\n任务提示词：\n按交付物输出结论。', '未提供 values 时全部用默认值')
  assert.equal(composeTaskTemplateText({ prompt: '只要提示词', inputs: [] }, []), '任务提示词：\n只要提示词', '没有输入项时只有提示词块')
  assert.equal(composeTaskTemplateText({ prompt: '   ', inputs: [{ label: '环境', defaultValue: 'test', required: false }] }, []), '任务输入：\n- 环境：test', '提示词全空白时不出提示词块')
  assert.equal(composeTaskTemplateText(null, ['x']), '', '没有模板时模板文本为空')
  assert.equal(composeTaskTemplateText(undefined, ['x']), '', '缺字段时模板文本为空')
  assert.equal(composeTaskTemplateText('文本', ['x']), '', '非对象模板按无模板处理')
})

test('模板必填规则：默认值即满足必填，缺值返回字段名用于报错', async () => {
  const { missingTaskTemplateInput } = await loadTemplateHelpers()
  const template = { prompt: '', inputs: [
    { label: '负责人', defaultValue: '', required: true },
    { label: '环境', defaultValue: 'test', required: true },
    { label: '备注', defaultValue: '', required: false },
  ] }
  assert.equal(missingTaskTemplateInput(template, ['', '', '']), '负责人', '必填项用户值与默认值都为空时报该字段')
  assert.equal(missingTaskTemplateInput(template, ['  张三  ', '', '']), '', '必填项有用户值即通过（值先去空白）')
  assert.equal(missingTaskTemplateInput(template, ['张三', 'prod', '顺手清理']), '', '全部有值时无缺失')
  const withDefaults = { prompt: '', inputs: [{ label: '环境', defaultValue: 'test', required: true }, { label: '备注', defaultValue: '', required: false }] }
  assert.equal(missingTaskTemplateInput(withDefaults, undefined), '', '必填项有默认值即通过')
  assert.equal(missingTaskTemplateInput(withDefaults, ['']), '', 'values 短于 inputs 时用默认值补齐')
  assert.equal(missingTaskTemplateInput(withDefaults, ['   ']), '', '必填项只有空白也算未填，但默认值补齐后通过')
  assert.equal(missingTaskTemplateInput({ prompt: 'x', inputs: [] }, []), '', '没有输入项时无缺失')
  assert.equal(missingTaskTemplateInput(null, []), '', '无模板时无缺失')
  assert.equal(missingTaskTemplateInput({ prompt: '', inputs: [{ label: '', defaultValue: '', required: true }] }, []), '第 1 项', '必填项没有字段名时回退序号')
})

test('任务描述最终值：有模板时追加补充说明，无模板时原样使用描述', async () => {
  const { composeTaskDescription } = await loadTemplateHelpers()
  const template = { prompt: '按节点流程执行。', inputs: [{ label: '验收', defaultValue: 'npm test 通过', required: true }] }
  assert.equal(
    composeTaskDescription(template, [], '  只跑单测  '),
    '任务输入：\n- 验收：npm test 通过\n\n任务提示词：\n按节点流程执行。\n\n补充说明：\n只跑单测',
    '补充说明非空时追加在模板文本之后',
  )
  assert.equal(composeTaskDescription(template, [], '   '), '任务输入：\n- 验收：npm test 通过\n\n任务提示词：\n按节点流程执行。', '补充说明留空时不追加分支')
  assert.equal(composeTaskDescription(null, [], '普通任务描述'), '普通任务描述', '无模板时描述就是用户填写值')
  assert.equal(composeTaskDescription(undefined, ['x'], '  '), '', '无模板且描述为空时结果为空串')
  assert.equal(composeTaskDescription({}, [], ''), '', '空模板对象不产生任何文本')
})

test('模板规范化：最多 12 项、去重、丢弃全空项、缺失字段容错', async () => {
  const { TASK_TEMPLATE_INPUT_LIMIT, normalizeTaskPromptTemplate, templateEditorDraft, taskCatalogKey } = await loadTemplateHelpers()
  assert.equal(TASK_TEMPLATE_INPUT_LIMIT, 12, '模板输入项上限 12')
  assert.deepEqual(normalizeTaskPromptTemplate(undefined), { prompt: '', inputs: [] }, '旧记录缺字段容错为空模板')
  assert.deepEqual(normalizeTaskPromptTemplate({ prompt: null, inputs: null }), { prompt: '', inputs: [] }, 'null 字段容错')
  assert.deepEqual(normalizeTaskPromptTemplate({ prompt: 'p', inputs: 'x' }), { prompt: 'p', inputs: [] }, 'inputs 非数组时按空处理')
  const many = Array.from({ length: 15 }, (_, index) => ({ label: '项' + index, required: false }))
  assert.equal(normalizeTaskPromptTemplate({ prompt: '', inputs: many }).inputs.length, 12, '超过 12 项只保留前 12 项')
  const mixed = normalizeTaskPromptTemplate({ prompt: '', inputs: [
    { label: ' 仓库 ', defaultValue: 'a', required: false },
    null,
    { label: '', hint: '', defaultValue: '', required: false },
    { label: '仓库', defaultValue: 'b', required: true },
    { label: '仓库 ', hint: '同一个字段', defaultValue: 'c', required: false },
    { label: '', hint: '', defaultValue: '', required: true },
    { label: '分支', hint: '填分支名', defaultValue: '', required: false },
  ] })
  assert.deepEqual(mixed.inputs.map(item => item.label), ['仓库', '', '分支'], '同名项去重、字段名去空白、全空项被丢弃')
  assert.deepEqual(mixed.inputs[0], { label: '仓库', hint: '', defaultValue: 'a', required: false }, '保留首次出现的项内容')
  assert.equal(mixed.inputs[1].required, true, '只有必填标记的行不会被丢弃')
  const blankRows = templateEditorDraft({ prompt: 'p', inputs: [{ label: '', hint: '', defaultValue: '', required: false }] })
  assert.equal(blankRows.inputs.length, 1, '配置页编辑时保留空白行，用户才能继续填写')
  assert.deepEqual(templateEditorDraft(undefined), { prompt: '', inputs: [] }, '配置页对旧记录容错')
  assert.equal(templateEditorDraft({ prompt: '', inputs: many }).inputs.length, 12, '配置页也限制 12 项')
  assert.equal(taskCatalogKey('node-1', 'flow-a'), 'node-1/flow-a', '目录条目键由节点与工作流名组成')
})

test('最终任务描述长度：模板与补充说明拼装后不得超服务端 20000 字上限', async () => {
  const { TASK_DESCRIPTION_LIMIT, composeTaskTemplateText, composeTaskDescription, taskDescriptionLengthError } = await loadTemplateHelpers()
  assert.equal(TASK_DESCRIPTION_LIMIT, 20000, '上限与服务端 node.task.submit 的 20000 字一致')
  const nodeTools = await readFile(new URL('../lib/node-tools.mjs', import.meta.url), 'utf8')
  assert.match(nodeTools, /最多 20000 字/, '节点工具文案同样声明 20000 字上限')
  assert.equal(taskDescriptionLengthError(''), '', '空描述没有长度问题')
  assert.equal(taskDescriptionLengthError(undefined), '', '缺字段容错')
  const template = { prompt: '按流程执行。', inputs: [{ label: '验收', defaultValue: 'npm test 通过', required: true }] }
  const base = composeTaskTemplateText(template, [])
  const fit = 'y'.repeat(TASK_DESCRIPTION_LIMIT - (base + '\n\n补充说明：\n').length)
  const over = fit + 'y'
  const exact = composeTaskDescription(template, [], fit)
  const exceeded = composeTaskDescription(template, [], over)
  assert.equal(exact.length, TASK_DESCRIPTION_LIMIT, '构造出恰好 20000 字的边界')
  assert.equal(exceeded.length, TASK_DESCRIPTION_LIMIT + 1, '构造出超出 1 字的边界')
  assert.equal(taskDescriptionLengthError(exact), '', '恰好 20000 字可通过')
  assert.equal(taskDescriptionLengthError(exceeded), '最终任务描述 20001 字，超过 20000 字上限，提交会被截断，请精简描述。', '超一个即给出当前长度与上限')
  const plain = 'z'.repeat(TASK_DESCRIPTION_LIMIT)
  assert.equal(taskDescriptionLengthError(composeTaskDescription(null, [], plain)), '', '无模板的长描述同样只在超限时拦截')
  assert.notEqual(taskDescriptionLengthError(composeTaskDescription(null, [], plain + 'z')), '', '无模板超限同样拦截')
})

test('任务中心：已知任务流列表、分组与状态、选中节点信息与加载失败容错', async () => {
  const source = await readSource()
  const taskCenter = taskCenterOf(source)
  assert.match(taskCenter, /const \[catalog, setCatalog\] = useState\(\[\]\)/)
  assert.match(taskCenter, /const \[catalogLocalNodeId, setCatalogLocalNodeId\] = useState\(''\)/)
  assert.match(taskCenter, /const result = await rpc\('workflow\.catalog'\)/, '调用 workflow.catalog 读取目录')
  assert.match(taskCenter, /setCatalog\(Array\.isArray\(result\?\.workflows\) \? result\.workflows : \[\]\)/, '目录缺字段时按空列表处理')
  assert.match(taskCenter, /setCatalogLocalNodeId\(result\?\.localNodeId \|\| ''\)/)
  assert.match(taskCenter, /setError\('读取已知任务流失败：' \+ error\.message\)/, '加载失败用 setError 显示')
  assert.match(taskCenter, /if \(!composerOpen \|\| catalogRequested\.current\) return/, '发起表单展开时才加载目录，不重复请求')
  assert.match(taskCenter, /h\('option', \{ value: '' \}, '不指定（自动判断）'\)/, '默认选项保持不指定，普通任务不受影响')
  assert.match(taskCenter, /'aria-label': '从已知任务流选择'/)
  assert.match(taskCenter, /h\('optgroup', \{ key: group\.nodeId, label: group\.label \+ ' · ' \+ group\.state \}/, '列表按节点分组显示节点名与状态')
  assert.match(taskCenter, /String\(item\.workflowName \|\| '未命名工作流'\) \+ ' · 修订 ' \+ \(item\.revision \?\? '—'\) \+ ' · ' \+ catalogStateLabel\(item\)/, '每项显示工作流名、修订与本机或在线离线')
  assert.match(taskCenter, /isLocalCatalogNode\(item\) \? '本机' : item\?\.online === true \? '在线' : '离线'/, '本机优先于在线状态')
  assert.match(taskCenter, /item\?\.local === true \|\| \(Boolean\(catalogLocalNodeId\) && item\?\.nodeId === catalogLocalNodeId\)/, '本机判定兼容 local 与 localNodeId')
  assert.equal(/catalog[^\n]*\.sort\(/.test(taskCenter), false, '客户端不重排目录顺序，本机在前由服务端给出')
  assert.match(taskCenter, /\['节点', selectedCatalog\.nodeName \|\| '未命名节点'\]/, '显示选中条目节点名')
  assert.match(taskCenter, /\['节点 ID', selectedCatalog\.nodeId \|\| '—'\]/)
  assert.match(taskCenter, /\['连接状态', catalogStateLabel\(selectedCatalog\)\]/)
  assert.match(taskCenter, /\['工作流', \(selectedCatalog\.workflowName \|\| '未命名工作流'\) \+ ' · 修订 ' \+ \(selectedCatalog\.revision \?\? '—'\)\]/)
  assert.match(taskCenter, /\['自检', selectedCatalog\.selfChecked === true \? '已完成自检' : '未自检'\]/)
  assert.match(taskCenter, /h\('dl', \{ className: 'bp-kv' \}, catalogInfo\.flatMap/, '节点信息用现有键值对样式渲染')
})

test('任务中心：选择回填、手动改字段即失选、模板输入与描述组装、提交后清空', async () => {
  const source = await readSource()
  const taskCenter = taskCenterOf(source)
  assert.match(taskCenter, /const chooseCatalog = key => \{/)
  assert.match(taskCenter, /catalog\.find\(entry => taskCatalogKey\(entry\.nodeId, entry\.workflowName\) === key\)/)
  assert.match(taskCenter, /setNewTargetNodeId\(item\?\.nodeId \|\| ''\)/)
  assert.match(taskCenter, /setNewWorkflowName\(item\?\.workflowName \|\| ''\)/)
  assert.match(taskCenter, /const selectedCatalogKey = selectedCatalog \? taskCatalogKey\(selectedCatalog\.nodeId, selectedCatalog\.workflowName\) : ''/, '未匹配任何目录项时选择回到不指定')
  assert.match(taskCenter, /useEffect\(\(\) => \{ setTemplateValues\(current => current\.length \? \[\] : current\) \}, \[selectedCatalogKey\]\)/, '切换条目时重置模板输入值')
  assert.match(taskCenter, /const selectedTemplate = selectedCatalog\?\.taskPromptTemplate && typeof selectedCatalog\.taskPromptTemplate === 'object' \? selectedCatalog\.taskPromptTemplate : null/, '模板缺失时按无模板处理')
  assert.match(taskCenter, /selectedTemplate \? h\(TaskTemplateFields, \{ template: selectedTemplate, values: templateValues, onChangeValue: setTemplateValue \}\) : null/)
  assert.match(taskCenter, /const missingTemplateInput = missingTaskTemplateInput\(selectedTemplate, templateValues\)/)
  assert.match(taskCenter, /setError\('必填输入「' \+ missingTemplateInput \+ '」还没有值。'\)/, '必填缺失时报具体字段名且不提交')
  assert.ok(taskCenter.indexOf('missingTemplateInput') < taskCenter.indexOf("rpc('node.task.submit'"), '必填校验发生在提交 RPC 之前')
  assert.match(taskCenter, /hint: selectedTemplate \? '可留空，由模板项组成。' : '说明目标、背景和验收标准。'/, '有模板时描述作为补充说明可留空')
  assert.match(taskCenter, /placeholder: selectedTemplate \? '补充说明（可留空）' : '写下要完成的事情'/)
  assert.match(taskCenter, /setNewTitle\(''\); setNewDescription\(''\); setNewTargetNodeId\(''\); setNewWorkflowName\(''\); setTemplateValues\(\[\]\); setComposerOpen\(false\)/, '提交成功后清空输入与选择')
  assert.match(taskCenter, /const \[newTargetNodeId, setNewTargetNodeId\] = useState\(''\)/, '仍可手工填写目标节点')
  assert.match(taskCenter, /const \[newWorkflowName, setNewWorkflowName\] = useState\(''\)/, '仍可手工填写工作流名称')
  assert.equal(taskCenter.includes('workflowId'), false, '仍然不使用 workflowId')
  assert.equal(taskCenter.includes('templateId'), false, '仍然不使用 templateId')
  assert.equal((taskCenter.match(/payload\.[a-zA-Z]+ =/g) || []).join('|'), 'payload.targetNodeId =|payload.workflowName =', '目录与模板不引入新的提交字段')
})

test('WorkflowRunPanel 与工作流配置编辑器渲染任务提示词模板', async () => {
  const source = await readSource()
  const runPanel = runPanelOf(source)
  const workflows = workflowOf(source)
  assert.equal((source.match(/h\(TaskTemplateFields/g) || []).length, 2, '任务中心与发起面板复用同一模板输入组件')
  assert.match(source, /function TaskTemplateFields\(\{ template, values, onChangeValue \}\)/)
  assert.match(source, /meta: \[input\.hint, input\.required \? '必填项' : '可留空', input\.defaultValue \? '默认：' \+ input\.defaultValue : ''\]\.filter\(Boolean\)\.join\(' · '\)/, '输入项提示合并说明、必填与默认值')
  assert.match(source, /value: values\?\.\[index\] \?\? ''/, '模板输入是受控输入')
  assert.match(source, /placeholder: input\.defaultValue \|\| '可留空'/, '默认值同时作为占位提示')
  assert.match(runPanel, /const composed = composeTaskDescription\(template, templateValues, description\)/)
  assert.match(runPanel, /if \(missingTemplateInput\) \{ setError\('必填输入「' \+ missingTemplateInput \+ '」还没有值。'\); return \}/)
  assert.match(runPanel, /if \(!composed\.trim\(\)\) \{ setError\('请填写任务描述。'\); return \}/)
  assert.match(runPanel, /setTitle\(''\); setDescription\(''\); setTemplateValues\(\[\]\)/, '发起成功后清空模板值')
  assert.match(runPanel, /if \(workflowName\) payload\.workflowName = workflowName/)
  assert.match(runPanel, /if \(localNodeId\) payload\.targetNodeId = localNodeId/)
  assert.match(workflows, /title: '任务提示词模板', description: '发起任务时带给 AI 的提示。'/)
  assert.ok(workflows.indexOf("title: '基本信息'") < workflows.indexOf("title: '任务提示词模板'"), '模板卡片在基本信息之后')
  assert.ok(workflows.indexOf("title: '任务提示词模板'") < workflows.indexOf("title: '调用范围'"), '模板卡片在调用范围之前')
  assert.match(workflows, /label: '固定提示词'/)
  assert.match(workflows, /label: '字段名称'/)
  assert.match(workflows, /label: '默认值'/)
  assert.match(workflows, /label: '填写说明'/)
  assert.match(workflows, /h\(Check, \{ checked: input\.required, label: '必填', onChange: value => changeTemplate\(next => \{ next\.inputs\[index\]\.required = value \}\) \}\)/)
  assert.match(workflows, /'＋ 添加输入项'/)
  assert.match(workflows, /disabled: templateDraft\.inputs\.length >= TASK_TEMPLATE_INPUT_LIMIT/, '达到 12 项后不能再添加')
  assert.match(workflows, /'清空模板'/)
  assert.match(workflows, /const clearTaskTemplate = \(\) => change\(next => \{ next\.taskPromptTemplate = \{ prompt: '', inputs: \[\] \} \}\)/, '允许清空模板')
  assert.match(workflows, /'删除'/)
  assert.match(workflows, /const changeTemplate = mutate => change\(next => \{ const current = templateEditorDraft\(next\.taskPromptTemplate\); mutate\(current\); next\.taskPromptTemplate = current \}\)/, '模板改动经现有 change 写回 editor')
  assert.match(workflows, /next\.inputs\[index\]\.label = value/, '字段名称可编辑')
  assert.match(workflows, /next\.inputs\[index\]\.defaultValue = value/, '默认值可编辑')
  assert.match(workflows, /next\.inputs\[index\]\.hint = value/, '说明可编辑')
  assert.match(workflows, /next\.inputs\.splice\(index, 1\)/, '可删除单项')
  assert.match(workflows, /const editableDraft = draft => \{ const next = clone\(draft \|\| blankDraft\(\)\); next\.taskPromptTemplate = templateEditorDraft\(next\.taskPromptTemplate\); return next \}/, '载入旧记录时补齐模板字段')
  assert.match(workflows, /setEditor\(editableDraft\(record\.draft\)\)/)
  assert.match(workflows, /setEditor\(editableDraft\(result\.draft\)\)/, '保存后仍容错')
  assert.match(workflows, /rpc\('workflow\.save', \{ workflow: editor, expectedRevision: editor\.revision \}\)/, '保存与发布链路不变')
  assert.match(workflows, /rpc\('workflow\.publish', \{ id: saved\.id \}\)/, '发布仍走原 RPC')
})

test('客户端模板上限与服务端 lib/task-prompt-template.mjs 一致', async () => {
  const server = await readFile(new URL('../lib/task-prompt-template.mjs', import.meta.url), 'utf8')
  const { source } = await loadTemplateHelpers()
  const pick = (text, name) => Number(new RegExp(name + ' = (\\d+)').exec(text)[1])
  assert.equal(pick(source, 'TASK_TEMPLATE_INPUT_LIMIT'), pick(server, 'TASK_PROMPT_INPUT_LIMIT'), '输入项上限与服务端一致')
  assert.equal(pick(source, 'TASK_TEMPLATE_PROMPT_LIMIT'), pick(server, 'TASK_PROMPT_PROMPT_LIMIT'), '提示词上限与服务端一致')
  assert.equal(pick(source, 'TASK_TEMPLATE_LABEL_LIMIT'), pick(server, 'TASK_PROMPT_LABEL_LIMIT'), '字段名上限与服务端一致')
  assert.equal(pick(source, 'TASK_TEMPLATE_HINT_LIMIT'), pick(server, 'TASK_PROMPT_HINT_LIMIT'), '说明上限与服务端一致')
  assert.equal(pick(source, 'TASK_TEMPLATE_DEFAULT_LIMIT'), pick(server, 'TASK_PROMPT_DEFAULT_LIMIT'), '默认值上限与服务端一致')
})

test('客户端不引入新依赖、新注释与旧模板概念', async () => {
  const source = await readSource()
  assert.equal(source.includes('templateId'), false, 'templateId 不出现')
  assert.equal(source.includes('执行模板'), false, '不出现执行模板文案')
  assert.equal(source.includes('任务提示词模板'), true, '统一叫任务提示词模板')
  assert.equal(/^\s*\/\/[^/]/m.test(source), false, '代码不写行注释')
  assert.equal(source.includes('/*'), false, '代码不写块注释')
  assert.equal(source.includes("require('"), true, '仍然只 require 宿主提供的 react')
  assert.equal((source.match(/require\('/g) || []).length, 1, '不新增依赖')
  assert.match(source, /\.bp-setting \+ \.bp-subcard\{margin-top:10px;\}/, '仅用现有样式变量补齐新块间距')
  assert.equal(source.includes('gradient'), false, '不引入渐变')
})
