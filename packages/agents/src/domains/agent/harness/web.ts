import type { WebCall } from '../../capabilities/web/search.ts'
import { executeWeb } from '../../capabilities/web/execute.ts'
import { managementDb } from '../../registry/db.ts'
import { findProviderSearchModel } from '../../registry/web-search.ts'
import { currentToolTrace } from '../approvals/permissions.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createWebHandler(deps: AgentHarnessDeps): WebCall {
  return async (tool, argument, context, maximum) =>
    executeWeb(
      await deps.local(),
      deps.web,
      await deps.harness(),
      deps.toolSettings,
      deps.scopedCredentials,
      deps.serial,
      deps.refusal,
      tool,
      argument,
      context,
      maximum,
      { agentId: deps.agentId(), recordChat: deps.recordChat, ...currentToolTrace() },
      (provider) => findProviderSearchModel(managementDb(deps.env.MANAGEMENT_DB), provider),
    )
}
