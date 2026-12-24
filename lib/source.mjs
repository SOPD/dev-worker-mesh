export function triggerLabel(trigger) {
  const kind = String(trigger?.kind || 'unknown')
  if (kind === 'web') return '网页'
  if (kind === 'qq') {
    const scope = trigger?.qq?.scope
    return scope === 'group' ? 'QQ 机器人（群聊）' : scope === 'c2c' ? 'QQ 机器人（私聊）' : 'QQ 机器人'
  }
  if (kind === 'agent') return 'DSH 对话 / Agent 工具'
  if (kind === 'ui') return 'DSH 面板操作'
  if (kind === 'peer') return '节点代执行（接收自其他节点）'
  if (kind === 'im') {
    const platform = String(trigger?.im?.platform || 'IM')
    const label = String(trigger?.im?.label || '').trim()
    return `IM 网关：${platform}${label ? `（${label}）` : ''}`
  }
  return kind
}

/** Recover the IM platform behind a generic DSH IM-hosted Agent tool call; direct chat stays "agent". */
export function imTriggerFromExecution(ctx, exec) {
  try {
    const sessionId = exec?.agent?.id
    if (!sessionId) return { kind: 'agent' }
    const im = ctx.get('im')
    const message = im?.sessions?.trigger?.(sessionId)
    const chat = message?.chat
    if (!chat) return { kind: 'agent' }
    let bot
    try { bot = ctx.get('imConnector')?.get?.(chat.bot) } catch {}
    const platform = String(bot?.platform || chat.source || 'im')
    const label = String(bot?.label || '').trim()
    return { kind: 'im', im: { platform, ...(label ? { label } : {}) } }
  } catch {
    return { kind: 'agent' }
  }
}
