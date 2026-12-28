import type { HandoffView } from '@kodama/agents/protocol'

export async function finishHandoffAction(input: {
  confirmed: HandoffView
  agentId: string
  requestId: string
  stillOnConversation: () => boolean
  navigate: (link: string) => Promise<void>
  refresh: () => Promise<void>
}): Promise<void> {
  const { confirmed } = input
  const link = confirmed.destinationLink
  const canNavigate =
    link !== undefined &&
    !confirmed.needsMemberSelection &&
    confirmed.sourceAgentId === input.agentId &&
    confirmed.sourceRequestId === input.requestId &&
    input.stillOnConversation()
  const refresh = input.refresh().then(
    () => undefined,
    () => undefined,
  )
  if (!canNavigate) {
    await refresh
    return
  }
  void refresh
  await input.navigate(link)
}

export function mergeHandoffOverrides(
  agentId: string,
  requestId: string,
  items: readonly HandoffView[],
  overrides: Readonly<Record<string, HandoffView>>,
): HandoffView[] {
  return items.map((item) => {
    const override = overrides[item.handoffKey]
    if (
      override === undefined ||
      override.sourceAgentId !== agentId ||
      override.sourceRequestId !== requestId ||
      override.revision < item.revision
    ) {
      return item
    }
    return override
  })
}
