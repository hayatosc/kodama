import type { WorkspaceMessageView } from '@kodama/agents/protocol'

type Linked = Pick<WorkspaceMessageView, 'messageId' | 'actor' | 'content' | 'replyToMessageId'>

export function requestBehind(messages: readonly Linked[], reply: Linked): string | undefined {
  const seen = new Set<string>()
  let current: Linked | undefined = reply
  while (current !== undefined && !seen.has(current.messageId)) {
    if (current.actor.kind === 'operator') return current.content
    seen.add(current.messageId)
    const parentId: string | undefined = current.replyToMessageId
    current = messages.find((message) => message.messageId === parentId)
  }
  return undefined
}

export function draftWithRequest(draft: string, request: string): string {
  if (draft.trim() === '') return request
  return draft.includes(request) ? draft : `${draft.trimEnd()}\n\n${request}`
}
