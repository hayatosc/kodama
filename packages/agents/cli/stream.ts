import { sseFrames } from '../src/shared/sse.ts'

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function blockText(block: unknown): string {
  return object(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''
}

function messageBlocks(value: unknown): string[] {
  if (!object(value) || value.role !== 'assistant' || !Array.isArray(value.content)) return []
  return value.content.map(blockText)
}

function entryText(value: unknown): string {
  return object(value) && Array.isArray(value.model)
    ? value.model.flatMap(messageBlocks).join('')
    : ''
}

function updateBlocks(blocks: string[], changes: unknown[]) {
  let appended: string | undefined = ''
  for (const change of changes) {
    if (!object(change)) continue
    if (change.type === 'message') {
      blocks = messageBlocks(change.message)
      appended = undefined
      continue
    }
    const index = change.contentIndex ?? 0
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > blocks.length)
      continue
    if (change.type === 'text_delta' && typeof change.delta === 'string') {
      if (index < blocks.length - 1 && blocks.slice(index + 1).some(Boolean)) appended = undefined
      else if (appended !== undefined) appended += change.delta
      blocks[index] = (blocks[index] ?? '') + change.delta
    } else if (change.type === 'block') {
      blocks[index] = blockText(change.block)
      appended = undefined
    } else if ('block' in change) {
      blocks.splice(index, 0, blockText(change.block))
      appended = undefined
    }
  }
  return { blocks, appended }
}

export function terminalSafe(text: string): string {
  return text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (character) =>
    character === '\n' || character === '\t'
      ? character
      : `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`,
  )
}

export async function printStream(
  stream: ReadableStream<Uint8Array>,
  write: (text: string) => void,
  events = false,
): Promise<void> {
  let submissionId: number | undefined
  let blocks: string[] = []
  let printed = ''
  const entries = new Map<number, string>()
  const render = (text: string) => {
    if (text === printed) return
    if (text.startsWith(printed)) write(text.slice(printed.length))
    else write('\n' + text)
    printed = text
  }
  for await (const { data } of sseFrames(stream)) {
    const event: unknown = JSON.parse(data)
    if (!object(event)) throw new Error('Invalid agent event')
    if (events) write(JSON.stringify(event) + '\n')
    if (event.type === 'submission' && object(event.record)) {
      if (event.record.status === 'unanswered') {
        throw new Error('Agent did not answer: ' + JSON.stringify(event.record))
      }
      if (event.record.status === 'done') {
        if (!events) {
          const answer = event.record.answer
          const text = typeof answer === 'number' ? entries.get(answer) : undefined
          if (text !== undefined) render(text)
          write('\n')
        }
        return
      }
    }
    if (events) continue
    if (event.type === 'accepted' && typeof event.submissionId === 'number')
      submissionId = event.submissionId
    if (event.type === 'snapshot' && Array.isArray(event.entries)) {
      entries.clear()
      for (const entry of event.entries) {
        if (object(entry) && typeof entry.id === 'number') entries.set(entry.id, entryText(entry))
      }
      if (
        submissionId !== undefined &&
        object(event.run) &&
        Array.isArray(event.run.inputs) &&
        event.run.inputs.includes(submissionId) &&
        object(event.generation)
      ) {
        blocks = messageBlocks(event.generation.message)
        render(blocks.join(''))
      }
    }
    if (event.type === 'message_start') {
      if (printed) write('\n')
      printed = ''
      blocks = messageBlocks(event.message)
      render(blocks.join(''))
    }
    if (event.type === 'message_update' && Array.isArray(event.changes)) {
      const updated = updateBlocks(blocks, event.changes)
      blocks = updated.blocks
      if (updated.appended === undefined) render(blocks.join(''))
      else if (updated.appended) {
        printed += updated.appended
        write(updated.appended)
      }
    }
    if (event.type === 'message_end' && object(event.entry)) render(entryText(event.entry))
  }
  throw new Error(
    'Connection closed before completion; retry only with the original agent UUID, request ID and content',
  )
}
