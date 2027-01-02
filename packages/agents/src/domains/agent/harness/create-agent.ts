import type { CreateAgentCall } from '../../capabilities/create-agent.ts'
import { createAgentFromChat } from '../create-agent.ts'
import { approvedAgentOverrides, approvedBinding } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createAgentHandler(deps: AgentHarnessDeps): CreateAgentCall {
  return async (input, api) => {
    assertAllowed(deps.refusal)
    const settings = await deps.toolSettings()
    if (!settings?.tools.includes('create_agent') || settings.toolPolicy?.create_agent === 'deny')
      throw new Error('create_agent_disabled')
    return createAgentFromChat(
      deps.env,
      deps.agentId(),
      settings,
      input,
      String(api.taskId),
      approvedBinding(api),
      deps.assertToolAllowed,
      approvedAgentOverrides(),
    )
  }
}
