/** Bounded operational reads for the profile's schedule and next run. @module */
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

/** Only active and paused tasks count towards the 100-open-task quota, so two 50-row pages per state suffice. */
export async function openReservations(
  rpc: Pick<AgentServiceRpc, 'scheduledTasks'>,
  agentId: string,
) {
  async function list(state: 'active' | 'paused') {
    const first = await rpc.scheduledTasks(agentId, { state })
    if (!first.nextCursor) return first.tasks
    const second = await rpc.scheduledTasks(agentId, { state, cursor: first.nextCursor })
    return [...first.tasks, ...second.tasks]
  }
  return (await Promise.all([list('active'), list('paused')])).flat()
}
