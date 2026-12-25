import { createHash, randomBytes } from 'node:crypto'

export function b64(value) {
  return Buffer.from(value).toString('base64')
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function randomToken() {
  return randomBytes(32).toString('base64url')
}

export function remoteTasks(snapshot) {
  return (snapshot.tasks || []).filter(task => task.origin === 'remote')
}

export function taskJson(text) {
  return JSON.stringify(text)
}
