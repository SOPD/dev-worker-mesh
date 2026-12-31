export const TASK_PROMPT_PROMPT_LIMIT = 8000
export const TASK_PROMPT_INPUT_LIMIT = 12
export const TASK_PROMPT_LABEL_LIMIT = 80
export const TASK_PROMPT_HINT_LIMIT = 200
export const TASK_PROMPT_DEFAULT_LIMIT = 500

const asTrimmed = (value, max) => String(value ?? '').trim().slice(0, max)

export function normalizeTaskPromptTemplate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const prompt = asTrimmed(value.prompt, TASK_PROMPT_PROMPT_LIMIT)
  const inputs = []
  const seen = new Set()
  for (const item of (Array.isArray(value.inputs) ? value.inputs : []).slice(0, TASK_PROMPT_INPUT_LIMIT)) {
    const label = String(item?.label ?? '').trim().slice(0, TASK_PROMPT_LABEL_LIMIT)
    if (!label || seen.has(label)) continue
    seen.add(label)
    inputs.push({
      label,
      hint: asTrimmed(item.hint, TASK_PROMPT_HINT_LIMIT),
      defaultValue: asTrimmed(item.defaultValue ?? item.default, TASK_PROMPT_DEFAULT_LIMIT),
      required: item.required === true,
    })
  }
  if (!prompt && !inputs.length) return null
  return { prompt, inputs }
}
