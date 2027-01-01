import type { WorkspaceFileView, WorkspaceMessageView } from '@kodama/agents/protocol'

/** Picks a source the request form can show: the file's own message when loaded, else the latest. */
export function fileRequestSource(
  file: Pick<WorkspaceFileView, 'sourceMessageId'>,
  messages: readonly Pick<WorkspaceMessageView, 'messageId' | 'actor'>[],
): string {
  const operatorMessages = messages.filter((message) => message.actor.kind === 'operator')
  const own = operatorMessages.find((message) => message.messageId === file.sourceMessageId)
  return (own ?? operatorMessages.at(-1))?.messageId ?? ''
}
