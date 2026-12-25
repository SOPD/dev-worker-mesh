const DRAFT_FIELDS = ['name', 'description', 'flow', 'resources', 'permissions']

function scanObjectEnd(text, start) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (escaped) { escaped = false; continue }
    if (inString) {
      if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

export function extractJsonObjects(text) {
  const spans = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    const end = scanObjectEnd(text, i)
    if (end < 0) continue
    spans.push({ start: i, end: end + 1, text: text.slice(i, end + 1) })
  }
  return spans
}

export function stripTrailingCommas(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (escaped) { out += ch; escaped = false; continue }
    if (inString) {
      out += ch
      if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === ',') {
      let k = i + 1
      while (k < text.length && /\s/.test(text[k])) k++
      if (k < text.length && (text[k] === '}' || text[k] === ']')) continue
    }
    out += ch
  }
  return out
}

export function parseJsonLenient(text) {
  try { return JSON.parse(text) } catch {}
  try { return JSON.parse(stripTrailingCommas(text)) } catch {}
  return null
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function draftScore(value) {
  let score = 0
  for (const field of DRAFT_FIELDS) {
    if (!(field in value)) continue
    score += field === 'flow' ? 2 : 1
  }
  return score
}

export function pickWorkflowDraftCandidate(text) {
  const spans = extractJsonObjects(text)
  if (!spans.length) return null
  const roots = spans.filter(span => !spans.some(other => other !== span && other.start < span.start && other.end > span.end))
  let best = null
  for (const root of roots) {
    const value = parseJsonLenient(root.text)
    if (!isPlainObject(value)) continue
    const candidate = { start: root.start, end: root.end, text: root.text, value }
    if (!best || draftScore(value) >= draftScore(best.value)) best = candidate
  }
  return best
}
