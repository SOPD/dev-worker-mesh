import { readFileSync } from 'node:fs'

function asset(name) {
  return readFileSync(new URL(`./web/${name}`, import.meta.url), 'utf8')
}

export const PAGE_HTML = asset('task-center.html')
export const PAGE_CSS = asset('task-center.css')
export const PAGE_JS = asset('task-center.js')
