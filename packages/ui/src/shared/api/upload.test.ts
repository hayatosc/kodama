import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { upload } from './upload.js'

let sent: FakeRequest[] = []
class FakeRequest extends EventTarget {
  upload = new EventTarget()
  status = 200
  response: unknown = { ok: true }
  open = vi.fn()
  setRequestHeader = vi.fn()
  abort = vi.fn()
  send = vi.fn(() => sent.push(this))
}

class FakeProgress extends Event {
  lengthComputable = true
  loaded = 1
  total = 4
}

beforeEach(() => {
  sent = []
  vi.useFakeTimers()
  vi.stubGlobal('XMLHttpRequest', FakeRequest)
  vi.stubGlobal('ProgressEvent', FakeProgress)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('waits as long as the upload advances, and gives up once it is silent', async () => {
  const onprogress = vi.fn()
  const result = upload('/files', new Blob(['a']), { onprogress })
  const settled = vi.fn()
  result.catch(settled)
  await vi.advanceTimersByTimeAsync(25_000)
  sent[0]?.upload.dispatchEvent(new FakeProgress('progress'))
  expect(onprogress).toHaveBeenCalledExactlyOnceWith(0.25)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(result).rejects.toThrow('no_answer')
  expect(sent[0]?.abort).toHaveBeenCalledOnce()
})

test('stops the request when it is cancelled', async () => {
  const controller = new AbortController()
  const result = upload('/files', new Blob(['a']), { signal: controller.signal })
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(sent[0]?.abort).toHaveBeenCalledOnce()
})
