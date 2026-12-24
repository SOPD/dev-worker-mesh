// DSH 凭据服务是按需就绪且可能重新挂载的服务。每次操作重新读取它，
// 不能把 apply 时得到的 undefined 缓存下来，否则之后所有读写都会失败。
export function createSecretStore(getCredentials) {
  const recordKey = ref => `dsh-dev-worker-mesh/${ref}`
  return {
    async get(ref) {
      const credentials = getCredentials()
      if (!credentials) return undefined
      const record = await credentials.readRecord(recordKey(ref))
      return record?.kind === 'api-key' ? record.key : undefined
    },
    async set(ref, value) {
      const credentials = getCredentials()
      if (!credentials) throw new Error('DSH 凭据服务不可用，不能安全保存凭据')
      await credentials.modifyRecord(recordKey(ref), async () => ({ kind: 'api-key', key: value }))
    },
    async remove(ref) {
      const credentials = getCredentials()
      if (!credentials) return
      await credentials.deleteRecord(recordKey(ref))
    },
  }
}
