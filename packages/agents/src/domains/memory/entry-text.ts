import type { EntryRecord } from '@earendil-works/pi-durable'
import { isRecord } from '../../shared/record.ts'
import { sliceCodePoints } from '../../shared/slice-code-points.ts'

export const TOOL_RESULT_TEXT_LIMIT = 2_000

type EntryRole =
  | 'user'
  | 'peer'
  | 'event'
  | 'scheduled'
  | 'assistant'
  | 'tool'
  | 'summary'
  | 'other'

export interface EntryText {
  id: number
  role: EntryRole
  text: string
}

function contentText(content: unknown, limit: number | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block['type'] === 'text' && typeof block['text'] === 'string') parts.push(block['text'])
    if (block['type'] === 'toolCall' && typeof block['name'] === 'string') {
      parts.push(`[tool ${block['name']} ${JSON.stringify(block['arguments'] ?? {})}]`)
    }
  }
  const text = parts.join('\n')
  return limit === undefined ? text : sliceCodePoints(text, 0, limit)
}

export function entryRole(kind: string): EntryRole {
  switch (kind) {
    case 'kodama.operator-message':
    case 'pi.user':
      return 'user'
    case 'kodama.agent-message':
      return 'peer'
    case 'kodama.event-message':
      return 'event'
    case 'kodama.scheduled-message':
      return 'scheduled'
    case 'pi.assistant':
      return 'assistant'
    case 'pi.tool-result':
      return 'tool'
    case 'pi.compaction':
      return 'summary'
    default:
      return 'other'
  }
}

export function entryAssistantProse(entry: EntryRecord): string | undefined {
  if (entryRole(entry.kind) !== 'assistant' || entry.model === undefined) return undefined
  const parts: string[] = []
  for (const message of entry.model) {
    if (message.role !== 'assistant') continue
    const content: unknown = message.content
    if (typeof content === 'string') {
      parts.push(content)
      continue
    }
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block['type'] === 'text' && typeof block['text'] === 'string') parts.push(block['text'])
    }
  }
  const text = parts.join('\n')
  return text.length === 0 ? undefined : text
}

export function entryText(entry: EntryRecord): EntryText | undefined {
  const role = entryRole(entry.kind)
  if (role === 'other' || entry.model === undefined) return undefined
  const limit = role === 'tool' ? TOOL_RESULT_TEXT_LIMIT : undefined
  const text = entry.model
    .map((message: unknown) => (isRecord(message) ? contentText(message['content'], limit) : ''))
    .filter((part) => part.length > 0)
    .join('\n')
  return text.length === 0 ? undefined : { id: entry.id, role, text }
}
