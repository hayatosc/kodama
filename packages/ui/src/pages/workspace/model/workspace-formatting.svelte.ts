import { WORKSPACE_MEMBER_LIMIT } from '@kodama/agents/protocol'
import { loadStreamdown } from '#entities/message/index.js'
import type { WorkspaceMessageView, WorkspaceTurnView } from '@kodama/agents/protocol'

const retryDelays = [2_000, 4_000, 8_000]

export function createWorkspaceFormatting(
  room: () => {
    messages: readonly Pick<WorkspaceMessageView, 'messageId' | 'turnId' | 'actor'>[]
    turns: readonly Pick<WorkspaceTurnView, 'turnId' | 'partialText'>[]
  },
) {
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>>>()
  let loading = false
  let disposed = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const recent: { id: string; attempts: number; retryAt: number }[] = []
  const proseId = $derived.by(() => {
    const turn = room().turns.findLast((item) => item.partialText)
    if (turn) return turn.turnId
    const message = room().messages.findLast((item) => item.actor.kind === 'agent')
    return message?.turnId ?? message?.messageId
  })

  async function load(): Promise<void> {
    if (disposed || loading || Streamdown !== undefined) return
    clearTimeout(retry)
    const id = proseId
    if (id === undefined) return
    let reply = recent.find((item) => item.id === id)
    if (!reply) {
      reply = { id, attempts: 0, retryAt: 0 }
      recent.push(reply)
      if (recent.length > WORKSPACE_MEMBER_LIMIT + 1) recent.shift()
    }
    if (reply.attempts > retryDelays.length) return
    const wait = reply.retryAt - Date.now()
    if (wait > 0) {
      retry = setTimeout(() => void load(), wait)
      return
    }
    loading = true
    try {
      const component = await loadStreamdown()
      if (!disposed) Streamdown = component
      return
    } catch {
      if (disposed) return
      reply.retryAt = Date.now() + (retryDelays[reply.attempts] ?? 0)
      reply.attempts++
    } finally {
      loading = false
    }
    void load()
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
