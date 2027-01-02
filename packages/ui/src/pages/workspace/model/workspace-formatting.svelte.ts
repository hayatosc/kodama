import { loadStreamdown } from '#entities/message/index.js'
import type { WorkspaceMessageView, WorkspaceTurnView } from '@kodama/agents/protocol'

const retryDelays = [2_000, 4_000, 8_000]

export function createWorkspaceFormatting(
  room: () => {
    messages: readonly Pick<WorkspaceMessageView, 'messageId' | 'actor'>[]
    turns: readonly Pick<WorkspaceTurnView, 'turnId' | 'partialText'>[]
  },
) {
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>>>()
  let loading = false
  let disposed = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const proseId = $derived(
    room().turns.findLast((turn) => turn.partialText)?.turnId ??
      room().messages.findLast((message) => message.actor.kind === 'agent')?.messageId,
  )

  async function load(attempt = 0): Promise<void> {
    if (disposed || loading || Streamdown !== undefined || proseId === undefined) return
    clearTimeout(retry)
    loading = true
    try {
      Streamdown = await loadStreamdown()
    } catch {
      const delay = retryDelays[attempt]
      if (!disposed && delay !== undefined) {
        retry = setTimeout(() => void load(attempt + 1), delay)
      }
    } finally {
      loading = false
    }
  }

  return {
    get Streamdown() {
      return Streamdown
    },
    get proseId() {
      return proseId
    },
    load,
    dispose() {
      disposed = true
      clearTimeout(retry)
    },
  }
}
