import type { UserMessage } from '@earendil-works/pi-ai'

export function withNote(message: UserMessage, note: string): UserMessage {
  const text = `\n\n[Host note: ${note}]`
  return {
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content + text
        : [...message.content, { type: 'text', text }],
  }
}
