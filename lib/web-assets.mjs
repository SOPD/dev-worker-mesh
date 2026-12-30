import { readFileSync } from 'node:fs'

const ASSETS = {
  html: 'task-center.html',
  css: 'task-center.css',
  js: 'task-center.js',
  settingsHtml: 'settings.html',
  settingsCss: 'settings.css',
  settingsJs: 'settings.js',
}

export function readWebAsset(key) {
  const name = ASSETS[key]
  if (!name) throw new Error('未知的网页资源：' + key)
  return readFileSync(new URL(`./web/${name}`, import.meta.url), 'utf8')
}
