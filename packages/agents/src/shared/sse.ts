import { streamChunks } from './http/stream.ts'

type SseFrame = { event: string; data: string }

export async function* sseFrames(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder()
  let pending = ''
  let endedWithCR = false
  let event = ''
  const data: string[] = []
  for await (const chunk of streamChunks(stream, signal)) {
    const text = decoder.decode(chunk, { stream: true })
    if (!text) continue
    let start = endedWithCR && text.startsWith('\n') ? 1 : 0
    endedWithCR = text.endsWith('\r')
    for (const match of text.matchAll(/\r\n?|\n/gu)) {
      if (match.index < start) continue
      const line = pending + text.slice(start, match.index)
      pending = ''
      start = match.index + match[0].length
      if (line === '') {
        if (data.length) {
          yield { event: event || 'message', data: data.join('\n') }
          if (signal?.aborted) return
        }
        data.length = 0
        event = ''
        continue
      }
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /u, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    pending += text.slice(start)
  }
}
