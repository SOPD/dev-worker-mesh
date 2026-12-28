export function createNodeTaskToolDefinitions(nodeService, { triggerFromExec } = {}) {
  const triggerFor = exec => typeof triggerFromExec === 'function' ? triggerFromExec(exec) : { kind: 'agent', agent: { sessionId: exec?.agent?.id ?? null } }
  return [
    {
      name: 'dev_worker_task_submit',
      description: '提交一个节点任务，只需 title 和 description，可选 targetNodeId 与 workflowName；返回 taskId，用 dev_worker_task_status 查询执行进度、结果与文件。未指定目标时，节点先判断本机能否执行，不能本机执行时向已关联节点广播邀请；任务由获授节点的 DSH Agent 执行，结果与文件写回本节点。执行开始后失败不会自动重试或改道，源节点也不会自动拆分任务。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务名称，例如 检查风控前端 bug 或 打包 Linux 版客户端' },
          description: { type: 'string', description: '原始任务描述，写清目标、背景与验收标准；最多 20000 字。不要在这里编造执行结果。' },
          targetNodeId: { type: 'string', description: '可选：目标节点 ID（UUID）。填写后只由该节点接取，目标不能执行时任务失败、不回退；留空由节点先判断本机是否适合。' },
          workflowName: { type: 'string', description: '可选：已发布工作流的精确名称。填写后只按该名称精确匹配执行节点本地的已发布工作流；匹配不到时不会改用其他工作流或通用任务。' },
          selectionMs: { type: 'integer', description: '可选：遴选时间（毫秒），默认 30000（30 秒），范围 0–86400000；窗口内到达的接受先排队，到点唯一授予，窗口结束后第一个有效接受立即获授。' },
          taskDeadlineMs: { type: 'integer', description: '可选：任务总生命周期（毫秒），默认 7200000（2 小时），最小 100；邀请、授予与凭据均在该时刻失效。' },
        },
        required: ['title', 'description'],
        additionalProperties: false,
      },
      async execute(args = {}, exec) {
        const created = await nodeService.createTask({ ...args, probeReply: args.probeReply ?? '好' }, { trigger: triggerFor(exec) })
        if (created.mode === 'local' && created.workflow === 'probe') {
          const task = await nodeService.waitForTask(created.taskId, { timeoutMs: 5000 }).catch(() => created)
          return { ok: task.status === 'succeeded', taskId: task.taskId, status: task.status, reply: task.result?.summary ?? null, pageUrl: task.pageUrl, error: task.error ?? null }
        }
        return { ok: true, taskId: created.taskId, status: created.status, pageUrl: created.pageUrl }
      },
    },
    {
      name: 'dev_worker_task_status',
      description: '按任务 UUID 查看本节点记录的任务状态、结果摘要、产物文件、失败信息与页面地址，包括本节点接收并执行的远端任务。',
      parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
      async execute(args = {}) {
        const task = nodeService.getTask(args.taskId)
        if (!task) return { ok: false, error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } }
        return { ok: true, task }
      },
    },
    {
      name: 'dev_worker_peer_add',
      description: '用对方节点地址和互联口令手工发起节点关联，不会自动发现局域网内的其他节点；成功后双方保存独立关联凭据并交换发现信息（节点名称、描述与各自可见的已发布工作流摘要）。互联口令只用于建立关联，不会出现在返回结果中。',
      parameters: { type: 'object', properties: { baseUrl: { type: 'string' }, linkToken: { type: 'string', description: '对方节点配置页显示的节点互联口令。' } }, required: ['baseUrl', 'linkToken'], additionalProperties: false },
      async execute(args = {}) {
        const peer = await nodeService.addPeer(args.baseUrl, args.linkToken)
        return { ok: true, peer }
      },
    },
  ]
}
