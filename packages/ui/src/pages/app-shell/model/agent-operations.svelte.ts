import { SvelteSet } from 'svelte/reactivity'
import { isReadable } from '#entities/agent/index.js'
import { readAgain } from '#shared/api/query-refresh.js'
import { useTimeout, watch } from '#shared/lib/effects/index.js'
import { readNotifications, type createWorkspaceReads } from '#widgets/app-shell/index.js'
import { memoryTranscript } from '#widgets/chat-transcript/index.js'
import type { AgentSummary } from '@kodama/agents/protocol'

interface AgentOperationsInput {
  reads: ReturnType<typeof createWorkspaceReads>
  selected(): AgentSummary | undefined
  unread(): { readonly current?: Record<string, number | null> | undefined }
}

export class AgentOperationsModel {
  readonly input: AgentOperationsInput
  approvalsCheckedAt = $state(Date.now())
  readonly ackInFlight = new SvelteSet<string>()

  constructor(input: AgentOperationsInput) {
    this.input = input

    useTimeout(
      () => {
        this.approvalsCheckedAt = Date.now()
        if (this.approvals) void readAgain(this.approvals)
      },
      () => {
        if (!this.approvals) return null
        const next = Math.min(...this.pendingApprovals.map((call) => call.expiresAt))
        return Number.isFinite(next) ? Math.max(0, next - Date.now()) : null
      },
    )

    watch(
      () => {
        const agentId = this.readable
        if (!agentId) return undefined
        return (this.input.unread().current?.[agentId] ?? 0) > 0 ? agentId : undefined
      },
      (agentId) => {
        if (!agentId || this.ackInFlight.has(agentId)) return
        this.ackInFlight.add(agentId)
        void readNotifications(agentId)
          .catch(() => {})
          .finally(() => this.ackInFlight.delete(agentId))
      },
    )
  }

  get readable(): string | undefined {
    const selected = this.input.selected()
    return selected?.kind === 'working' && isReadable(selected.status)
      ? selected.agentId
      : undefined
  }

  get approvals() {
    return this.readable ? this.input.reads.approvals(this.readable) : undefined
  }

  get pendingApprovals() {
    return (
      this.approvals?.current?.calls.filter((call) => call.expiresAt > this.approvalsCheckedAt) ??
      []
    )
  }

  get operations() {
    return this.readable ? this.input.reads.operations(this.readable) : undefined
  }

  get reports() {
    const selected = this.input.selected()
    return selected?.kind === 'dedicated' && isReadable(selected.status)
      ? this.input.reads.reports
      : undefined
  }

  get reportHistory() {
    return memoryTranscript(this.reports?.current, Boolean(this.reports?.error))
  }

  refreshVolatile(): void {
    if (this.reports) void readAgain(this.reports)
    if (this.approvals) void readAgain(this.approvals)
    if (this.operations) void readAgain(this.operations)
  }
}
