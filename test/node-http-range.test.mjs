import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { sendStoredFile } from '../lib/node-http.mjs'

const FILE_SIZE = 1024 * 1024

async function startFileServer(t, content) {
  const dir = await mkdtemp(join(tmpdir(), 'dwm-range-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'payload.bin')
  await writeFile(path, content)
  const file = { path, name: 'payload.bin', mediaType: 'application/octet-stream' }
  const server = createServer((req, res) => {
    sendStoredFile(req, res, file).catch(() => {
      if (!res.headersSent) { res.statusCode = 500; res.end() }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}`
}

async function requestRange(base, range, method = 'GET') {
  const headers = range === null ? {} : { range }
  const res = await fetch(base, { method, headers })
  const buffer = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, buffer }
}

test('bytes=-50 返回文件末尾 50 字节及正确 content-range/content-length', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=-50')
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), `bytes ${FILE_SIZE - 50}-${FILE_SIZE - 1}/${FILE_SIZE}`)
  assert.equal(res.headers.get('content-length'), '50')
  assert.ok(res.buffer.equals(content.subarray(FILE_SIZE - 50)), 'bytes=-50 内容应为最后 50 字节')
})

test('bytes=-N 的 N 大于文件长度时返回整个文件且状态为 206', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, `bytes=-${FILE_SIZE + 100}`)
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), `bytes 0-${FILE_SIZE - 1}/${FILE_SIZE}`)
  assert.equal(res.headers.get('content-length'), String(FILE_SIZE))
  assert.ok(res.buffer.equals(content), 'N 大于文件长度时应返回完整文件')
})

test('bytes=-0 返回 416', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=-0')
  assert.equal(res.status, 416)
})

test('bytes=- 缺失后缀范围返回 416', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=-')
  assert.equal(res.status, 416)
})

test('bytes=50- 返回从第 50 字节到文件末尾', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=50-')
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), `bytes 50-${FILE_SIZE - 1}/${FILE_SIZE}`)
  assert.ok(res.buffer.equals(content.subarray(50)), 'bytes=50- 内容应为第 50 字节起的剩余部分')
})

test('bytes=0-99 返回前 100 字节及正确 content-range', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=0-99')
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), `bytes 0-99/${FILE_SIZE}`)
  assert.equal(res.headers.get('content-length'), '100')
  assert.ok(res.buffer.equals(content.subarray(0, 100)), 'bytes=0-99 内容应为前 100 字节')
})

test('越界 Range 返回 416', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, `bytes=${FILE_SIZE}-`)
  assert.equal(res.status, 416)
})

test('非法 Range 返回 416', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, 'bytes=abc')
  assert.equal(res.status, 416)
})

test('无 Range 头返回 200 与完整文件', async (t) => {
  const content = randomBytes(FILE_SIZE)
  const base = await startFileServer(t, content)
  const res = await requestRange(base, null)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-length'), String(FILE_SIZE))
  assert.ok(res.buffer.equals(content), '无 Range 时应返回完整文件')
})
