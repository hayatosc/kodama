import { on } from 'svelte/events'

const SILENT_UPLOAD_MS = 30_000

export type UploadOptions = {
  signal?: AbortSignal
  /** Called with the share of the file that has been sent, from 0 to 1. */
  onprogress?: (sent: number) => void
}

/** Sends a file as it is. Unlike fetch, XMLHttpRequest tells how much of it has left the device. */
export async function upload(
  url: string,
  file: Blob,
  { signal, onprogress }: UploadOptions = {},
): Promise<unknown> {
  signal?.throwIfAborted()
  const done = Promise.withResolvers<unknown>()
  const request = new XMLHttpRequest()
  let silence: ReturnType<typeof setTimeout> | undefined
  const listen = () => {
    clearTimeout(silence)
    silence = setTimeout(() => {
      done.reject(new Error('no_answer'))
      request.abort()
    }, SILENT_UPLOAD_MS)
  }
  const stopListening = signal
    ? on(signal, 'abort', () => {
        done.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
        request.abort()
      })
    : undefined
  request.open('POST', url)
  request.responseType = 'json'
  request.setRequestHeader('content-type', 'application/octet-stream')
  on(request.upload, 'progress', (event) => {
    listen()
    if (event instanceof ProgressEvent && event.lengthComputable)
      onprogress?.(event.loaded / event.total)
  })
  on(request, 'error', () => done.reject(new TypeError('Failed to fetch')))
  on(request, 'load', () => {
    const { status } = request
    const body: unknown = request.response
    if (status >= 200 && status < 300) done.resolve(body)
    else done.reject(Object.assign(new Error('upload_failed'), { status, body }))
  })
  listen()
  request.send(file)
  try {
    return await done.promise
  } finally {
    clearTimeout(silence)
    stopListening?.()
  }
}
