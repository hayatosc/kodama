import type { FleetToolHandler } from '../../capabilities/fleet.ts'
import { executeFleetTool } from '../fleet.ts'
import { approvedBinding, approvedSelection } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createFleetHandler(deps: AgentHarnessDeps): FleetToolHandler {
  return async (call, api) => {
    assertAllowed(deps.refusal)
    const settings = await deps.toolSettings()
    if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
      throw new Error(`${call.tool}_disabled`)
    return executeFleetTool(
      deps.env,
      deps.agentId(),
      call,
      String(api.taskId),
      approvedBinding(api),
      deps.assertToolAllowed,
      approvedSelection(api),
    )
  }
}
