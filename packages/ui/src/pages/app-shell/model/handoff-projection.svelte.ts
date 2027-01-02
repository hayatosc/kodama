import {
  createHandoffGroups,
  createHandoffRequestBatches,
  handoffQueriesForRequests,
  type HandoffRevisions,
} from '#pages/agent-chat/@x/app-shell.js'
import { handoffsForRequests } from '#widgets/app-shell/index.js'
import type { AgentLive } from '#widgets/chat-transcript/index.js'
import type { SvelteMap } from 'svelte/reactivity'

interface HandoffProjectionInput {
  currentAgentId(): string | undefined
  received(): AgentLive
  revisions(): SvelteMap<string, HandoffRevisions>
}

export class HandoffProjectionModel {
  readonly input: HandoffProjectionInput
  readonly batchHandoffs = createHandoffRequestBatches()
  readonly groupHandoffs = createHandoffGroups()

  constructor(input: HandoffProjectionInput) {
    this.input = input
  }

  readonly agentId = $derived.by(() => this.input.currentAgentId())
  readonly requestKey = $derived.by(() =>
    this.input
      .received()
      .items.flatMap((item) => (item.kind === 'user' && item.requestId ? [item.requestId] : []))
      .join('\u0000'),
  )

  readonly batches = $derived(
    this.batchHandoffs(this.agentId ?? '', this.requestKey ? this.requestKey.split('\u0000') : []),
  )

  readonly queries = $derived.by(() => {
    const agentId = this.agentId
    return agentId
      ? handoffQueriesForRequests(
          agentId,
          this.batches,
          this.input.revisions().get(agentId),
          handoffsForRequests,
        )
      : []
  })

  readonly groups = $derived(this.groupHandoffs(this.agentId ?? '', this.batches, this.queries))
}
