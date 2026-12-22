import { formatFailureReason } from '#shared/api/failure.js'
import { watch } from '#shared/lib/effects/index.js'
import { toast } from '#shared/ui/toast/index.js'
import type { AgentSummary } from '@kodama/agents/protocol'

export type AgentCreated = (agent: AgentSummary, action: 'open' | 'refresh') => void | Promise<void>

export function useAgentCreation(
  isOpen: () => boolean,
  close: () => void,
  oncreated: AgentCreated,
) {
  let pending = $state<string>()
  let attempt: { key: string; requestId: string } | undefined

  watch(isOpen, () => () => {
    attempt = undefined
    pending = undefined
  })

  async function submit(
    key: string,
    create: (requestId: string) => Promise<AgentSummary | undefined>,
  ): Promise<void> {
    if (pending !== undefined || !isOpen()) return
    const request = attempt?.key === key ? attempt : { key, requestId: crypto.randomUUID() }
    attempt = request
    pending = key
    try {
      const agent = await create(request.requestId)
      if (!agent) return
      const activate = attempt === request && isOpen()
      if (activate) close()
      try {
        await oncreated(agent, activate ? 'open' : 'refresh')
      } catch (failure) {
        toast('エージェントは作成されましたが、画面を更新できませんでした', {
          description: formatFailureReason(failure),
          variant: 'destructive',
        })
      }
    } finally {
      if (attempt === request) pending = undefined
    }
  }

  return {
    get pending() {
      return pending
    },
    submit,
  }
}
