import type { Message } from '@earendil-works/pi-ai'
import {
  defineExtension,
  GenerationTask,
  hook,
  type EntryRecord,
  type Harness,
} from '@earendil-works/pi-durable'
import { currentRunInputs, operatorInput } from './inputs.ts'

const QUOTED_CHARACTERS = 300

/** Without this, models answer only the newest of the messages that arrived during one run. */
export function withUnanswered(messages: Message[], inputs: readonly EntryRecord[]): Message[] {
  const answered = messages.findLastIndex(
    (message) =>
      message.role === 'assistant' && !message.content.some((part) => part.type === 'toolCall'),
  )
  const waiting = messages.slice(answered + 1).filter((message) => message.role === 'user').length
  const requests = inputs
    .slice(inputs.length - Math.min(waiting, inputs.length))
    .flatMap((entry) => operatorInput(entry)?.content ?? [])
  const latest = messages.findLastIndex((message) => message.role === 'user')
  const message = messages[latest]
  if (requests.length < 2 || message?.role !== 'user') return messages
  const earlier = requests
    .slice(0, -1)
    .map((request) => JSON.stringify(request.slice(0, QUOTED_CHARACTERS)))
  const text = `\n\n[Host note: this message arrived while you were still working on ${earlier.join(', ')}. Those requests are not answered yet. Unless this message changes or cancels them, complete them too, and give the results of all of them in your final answer.]`
  const content =
    typeof message.content === 'string'
      ? message.content + text
      : [...message.content, { type: 'text' as const, text }]
  return messages.with(latest, { ...message, content })
}

export function unansweredExtension(harness: () => Promise<Harness>) {
  return defineExtension({
    name: 'kodama-unanswered',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async ({ messages }, _api, context) => ({
          messages: withUnanswered(
            [...messages],
            (await currentRunInputs(await harness(), context)) ?? [],
          ),
        }),
      }),
    ],
  })
}
