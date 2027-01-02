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

  get requestKey(): string {
    return this.input
      .received()
      .items.flatMap((item) => (item.kind === 'user' && item.requestId ? [item.requestId] : []))
      .join('\u0000')
  }

  get batches() {
    const key = this.requestKey
    return this.batchHandoffs(this.input.currentAgentId() ?? '', key ? key.split('\u0000') : [])
  }

  get queries() {
    const agentId = this.input.currentAgentId()
    return agentId
      ? handoffQueriesForRequests(
          agentId,
          this.batches,
          this.input.revisions().get(agentId),
          handoffsForRequests,
        )
      : []
  }

  get groups() {
    return this.groupHandoffs(this.input.currentAgentId() ?? '', this.batches, this.queries)
  }
}
