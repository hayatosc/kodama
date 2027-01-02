import { SvelteMap } from 'svelte/reactivity'
import {
  createAgentEventStream,
  createLiveAgentChat,
  nextHandoffRevisions,
  type HandoffRevisions,
} from '#pages/agent-chat/@x/app-shell.js'
import { streamKeyOf } from '#widgets/app-shell/index.js'
import type { McpToolDisplayMap } from '#shared/lib/mcp.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentSummary, WorkspaceStreamEvent } from '@kodama/agents/protocol'

interface AgentRuntimeInput {
  rows(): readonly SidebarAgent[]
  summaries(): readonly AgentSummary[]
  currentAgentId(): string | undefined
  routeWorkspaceId(): string | undefined
  mcpTools(): McpToolDisplayMap | undefined
  refreshCurrent(agentId: string): void
  workspaceEvent(event: WorkspaceStreamEvent): void
}

export class AgentRuntimeModel {
  readonly input: AgentRuntimeInput
  readonly handoffRevisions = new SvelteMap<string, HandoffRevisions>()
  readonly stream: ReturnType<typeof createAgentEventStream>
  readonly live: ReturnType<typeof createLiveAgentChat>

  constructor(input: AgentRuntimeInput) {
    this.input = input
    this.stream = createAgentEventStream(
      () => streamKeyOf(this.input.summaries()),
      (agentId, event) => {
        this.live.dispatch(agentId, event)
        this.handoffRevisions.set(
          agentId,
          nextHandoffRevisions(this.handoffRevisions.get(agentId), event),
        )
      },
      {
        getWorkspaceId: () => this.input.routeWorkspaceId(),
        onWorkspaceEvent: (event) => this.input.workspaceEvent(event),
      },
    )
    this.live = createLiveAgentChat(
      () => this.input.rows(),
      Date.now,
      (agentId) => {
        if (agentId === this.input.currentAgentId()) this.input.refreshCurrent(agentId)
      },
      () => this.input.summaries(),
      () => this.stream.recover(),
      () => this.input.mcpTools(),
    )
  }

  dispose(): void {
    this.live.dispose()
  }
}
