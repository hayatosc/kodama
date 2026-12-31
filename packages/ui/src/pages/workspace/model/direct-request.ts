import type { WorkspaceMessageView } from '@kodama/agents/protocol'

type Linked = Pick<
  WorkspaceMessageView,
  'messageId' | 'actor' | 'content' | 'replyToMessageId' | 'files'
>

/** Work needs words to act on, which a message that only carries files does not have. */
export function hasRequestText(message: Pick<WorkspaceMessageView, 'content'>): boolean {
  return message.content.trim() !== ''
}

export function requestBehind(messages: readonly Linked[], reply: Linked): Linked | undefined {
  const seen = new Set<string>()
  let current: Linked | undefined = reply
  while (current !== undefined && !seen.has(current.messageId)) {
    if (current.actor.kind === 'operator') return current
    seen.add(current.messageId)
    const parentId: string | undefined = current.replyToMessageId
    current = messages.find((message) => message.messageId === parentId)
  }
  return undefined
}

export function draftWithRequest(draft: string, request: string): string {
  if (request === '') return draft
  if (draft.trim() === '') return request
  return draft.includes(request) ? draft : `${draft.trimEnd()}\n\n${request}`
}
