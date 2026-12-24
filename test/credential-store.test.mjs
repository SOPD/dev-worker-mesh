import test from 'node:test'
import assert from 'node:assert/strict'
import { createSecretStore } from '../lib/credential-store.mjs'

function fakeCredentials() {
  const records = new Map()
  return {
    records,
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) { records.set(key, await mutate(records.get(key))) },
    async deleteRecord(key) { records.delete(key) },
  }
}

test('TC-1 凭据服务稍后就绪时，后续保存、读取和移除仍立即可用', async () => {
  let credentials
  const store = createSecretStore(() => credentials)
  assert.equal(await store.get('gitlab-read'), undefined)
  await store.remove('gitlab-read')
  await assert.rejects(store.set('gitlab-read', 'fake-token'), /DSH 凭据服务不可用/)

  credentials = fakeCredentials()
  await store.set('gitlab-read', 'fake-token')
  assert.equal(await store.get('gitlab-read'), 'fake-token')
  assert.deepEqual(credentials.records.get('dsh-dev-worker-mesh/gitlab-read'), { kind: 'api-key', key: 'fake-token' })

  const replacement = fakeCredentials()
  credentials = replacement
  await store.set('gitlab-read', 'rotated-fake-token')
  assert.equal(await store.get('gitlab-read'), 'rotated-fake-token')
  await store.remove('gitlab-read')
  assert.equal(await store.get('gitlab-read'), undefined)
})
