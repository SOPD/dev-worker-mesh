export function createNodeTaskToolDefinitions(nodeService, { triggerFromExec } = {}) {
  const triggerFor = exec => typeof triggerFromExec === 'function' ? triggerFromExec(exec) : { kind: 'agent', agent: { sessionId: exec?.agent?.id ?? null } }
  return [
    {
      name: 'dev_worker_task_submit',
      description: '向本节点提交一个任务，只需 title 和 description；可选 targetNodeId 指定目标节点、workflowName 指定精确工作流名称。源节点先依据本机环境、资源和已发布工作流做轻量适配推断：本机适合且有匹配工作流时在本机执行，否则按路由历史向已关联节点广播任务邀请。任务结果默认提交到源节点该任务的任务文件夹；源节点不会自动拆分任务。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务名称，例如 检查风控前端 bug 或 打包 Linux 版客户端' },
          description: { type: 'string', description: '原始任务描述。不要在这里编造执行结果。' },
          targetNodeId: { type: 'string', description: '可选：目标节点 ID（UUID 字符串）。填写后任务优先指向该节点；留空由节点自行判断。' },
          workflowName: { type: 'string', description: '可选：已发布工作流的精确名称。填写后任务优先请求该工作流。' },
          selectionMs: { type: 'integer', description: '可选：遴选时间（毫秒），默认 30 秒，最小 0；窗口内到达的接受先排队，到点从候选中唯一授予。' },
          taskDeadlineMs: { type: 'integer', description: '可选：任务总生命周期（毫秒），默认 2 小时；邀请、授予与凭据均在此时失效。' },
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
      description: '按任务 UUID 查看节点任务状态、结果、失败信息和页面地址。',
      parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
      async execute(args = {}) {
        const task = nodeService.getTask(args.taskId)
        if (!task) return { ok: false, error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } }
        return { ok: true, task }
      },
    },
    {
      name: 'dev_worker_peer_add',
      description: '用对方节点地址和互联口令手工发起节点关联，不会自动发现局域网内的其他节点；成功后双方保存独立的关联凭据、交换发现信息（节点名称、描述与各自可见的已发布工作流摘要）并尝试重连。口令只用于建联，不会出现在返回结果中。',
      parameters: { type: 'object', properties: { baseUrl: { type: 'string' }, linkToken: { type: 'string', description: '对方节点配置页显示的节点互联口令。' } }, required: ['baseUrl', 'linkToken'], additionalProperties: false },
      async execute(args = {}) {
        const peer = await nodeService.addPeer(args.baseUrl, args.linkToken)
        return { ok: true, peer }
      },
    },
  ]
}
