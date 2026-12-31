import * as v from 'valibot'
import type { AgentChange } from '#features/manage-agent/index.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const ReceiptSchema = v.object({
  agentId: v.string(),
  displayName: v.string(),
  version: v.number(),
  undo: v.union([v.object({ version: v.number() }), v.object({ displayName: v.string() })]),
})

export function undoableChange(
  receipt: unknown,
  agents: readonly AgentSummary[],
): AgentChange | undefined {
  const parsed = v.safeParse(ReceiptSchema, receipt)
  if (!parsed.success) return undefined
  const { agentId, displayName, version, undo } = parsed.output
  const agent = agents.find((row) => row.agentId === agentId)
  if (agent?.desiredVersion !== version) return undefined
  if (agent.status !== 'active' && agent.status !== 'paused') return undefined
  if ('displayName' in undo && agent.displayName !== displayName) return undefined
  return { agentId, version, undo }
}
