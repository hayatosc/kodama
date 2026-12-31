import type { Message } from '@earendil-works/pi-ai'
import { defineExtension, GenerationTask, hook } from '@earendil-works/pi-durable'
import { nearMonths } from '../../lib/timezone.ts'
import { withNote } from './host-note.ts'

const MONTH_WORDS = /[先今来]月|翌月|\b(?:last|this|next) month\b/iu

/** After dates in January were spoken of in December, models take February for the next month. */
export function withMonths(messages: Message[], now: number, timezone: string): Message[] {
  const latest = messages.findLastIndex((message) => message.role === 'user')
  const message = messages[latest]
  if (message?.role !== 'user') return messages
  const words =
    typeof message.content === 'string'
      ? message.content
      : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
  return MONTH_WORDS.test(words)
    ? messages.with(latest, withNote(message, nearMonths(now, timezone)))
    : messages
}

export function relativeMonthsExtension(now: () => number, timezone: () => string | undefined) {
  return defineExtension({
    name: 'kodama-relative-months',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: ({ messages }) => ({
          messages: withMonths([...messages], now(), timezone() ?? 'UTC'),
        }),
      }),
    ],
  })
}
