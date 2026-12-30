import { MAX_ARTIFACT_BYTES } from '@kodama/agents/events'
import { expect, test } from 'vite-plus/test'
import { readUpload } from './upload.server.js'

const url = new URL('https://kodama.test/api/agents/a/files?name=%E8%AD%B0%E4%BA%8B%E9%8C%B2.txt')
const post = (body: Uint8Array<ArrayBuffer>, type?: string) =>
  new Request(url, { method: 'POST', body, headers: type ? { 'content-type': type } : {} })

test('reads the body as the named file', async () => {
  const bytes = new Uint8Array([0, 255, 10])
  await expect(readUpload(post(bytes, 'application/octet-stream'), url)).resolves.toEqual({
    filename: '議事録.txt',
    mediaType: 'application/octet-stream',
    bytes,
  })
})

test('refuses what another site could send without asking, and a file that is too large', async () => {
  await expect(readUpload(post(new Uint8Array(1)), url)).rejects.toMatchObject({ status: 415 })
  await expect(readUpload(post(new Uint8Array(1), 'text/plain'), url)).rejects.toMatchObject({
    status: 415,
  })
  const large = post(new Uint8Array(MAX_ARTIFACT_BYTES + 1), 'application/octet-stream')
  await expect(readUpload(large, url)).rejects.toMatchObject({ status: 413 })
})
