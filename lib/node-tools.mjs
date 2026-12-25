export function createNodeTaskToolDefinitions(nodeService, { triggerFromExec } = {}) {
  const triggerFor = exec => typeof triggerFromExec === 'function' ? triggerFromExec(exec) : { kind: 'agent', agent: { sessionId: exec?.agent?.id ?? null } }
  return [
    {
      name: 'dev_worker_task_submit',
      description: '向本节点提交一个任务，只需 title 和 description。任务默认在本机隔离工作区执行；本机无法完成或没有执行器时，自动邀请已关联节点接手，结果与产物回传发起节点。源节点不会自动拆分任务。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务名称，例如 检查风控前端 bug 或 打包 Linux 版客户端' },
          description: { type: 'string', description: '原始任务描述。不要在这里编造执行结果。' },
          maxHops: { type: 'integer', description: '可选：节点转发的最大跳数。一般无需设置。' },
          offerTtlMs: { type: 'integer', description: '可选：节点接单邀请有效期（毫秒），默认 5 分钟；大型 mesh 或消息传播较慢时可调大，最大 24 小时。' },
          taskDeadlineMs: { type: 'integer', description: '可选：任务执行截止时间（毫秒）。一般无需设置。' },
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
      description: '用对方节点地址和互联口令手工发起节点关联，不会自动发现其他节点；成功后双方保存独立的关联凭据并尝试重连。口令只用于建联，不会出现在返回结果中。',
      parameters: { type: 'object', properties: { baseUrl: { type: 'string' }, linkToken: { type: 'string', description: '对方节点配置页显示的节点互联口令。' } }, required: ['baseUrl', 'linkToken'], additionalProperties: false },
      async execute(args = {}) {
        const peer = await nodeService.addPeer(args.baseUrl, args.linkToken)
        return { ok: true, peer }
      },
    },
  ]
}
