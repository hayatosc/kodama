import { isRecord } from '../record.ts'

export async function* bodyChunks(
  response: Response,
  maximum: number,
  signal: AbortSignal,
  observeBytes: (bytes: number) => void,
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted()
  observeBytes(0)
  if (!response.body) return
  let bytes = 0
  for await (const chunk of streamChunks(response.body, signal)) {
    bytes += chunk.byteLength
    observeBytes(bytes)
    signal.throwIfAborted()
    if (bytes > maximum) throw new Error('response_too_large')
    yield chunk
  }
  signal.throwIfAborted()
}

export async function readBody(
  response: Response,
  maximum: number,
  signal: AbortSignal,
  observeBytes: (bytes: number) => void = () => {},
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of bodyChunks(response, maximum, signal, observeBytes)) {
    chunks.push(chunk)
    bytes += chunk.byteLength
  }
  const result = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

export function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new Error('provider_response_invalid')
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('provider_response_invalid')
  }
}

export function sseData(text: string): string[] {
  const normalized = text.replace(/\r\n?/gu, '\n')
  if (normalized !== '' && !normalized.endsWith('\n\n'))
    throw new Error('provider_response_invalid')
  return normalized.split('\n\n').flatMap((event) => {
    const data = event
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /u, ''))
    return data.length ? [data.join('\n')] : []
  })
}

export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('provider_response_invalid')
  return value
}

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('provider_response_invalid')
  return value
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('provider_response_invalid')
  return value
}

export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export async function* streamChunks(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader()
  const cancel = () => void reader.cancel().catch(() => undefined)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    while (!signal?.aborted) {
      const chunk = await reader.read()
      if (chunk.done || signal?.aborted) return
      yield chunk.value
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
