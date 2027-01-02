import type { WorkspaceDiscoveryHandler } from '../../capabilities/workspace-discovery.ts'
import { managementDb } from '../../registry/db.ts'
import { activeMainAgent } from '../../registry/main-agent.ts'
import {
  discoverWorkspaces,
  workspaceOverview,
  workspaceStatus,
} from '../../workspaces/discovery.ts'
import { mutationInputs } from '../approvals/approval-resume.ts'
import { mutationResume } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import {
  currentRunProvenance,
  delegatedRequest,
  operatorInput,
} from '../../../protocol/input-provenance.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createWorkspaceDiscoveryHandler(deps: AgentHarnessDeps): WorkspaceDiscoveryHandler {
  return async (call, api, context) => {
    assertAllowed(deps.refusal)
    const settings = await deps.toolSettings()
    if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
      throw new Error('workspace_discovery_disabled')
    const db = managementDb(deps.env.MANAGEMENT_DB)
    const agentId = deps.agentId()
    const authorize = async () => {
      const currentSettings = await deps.toolSettings()
      if (
        !currentSettings?.tools.includes(call.tool) ||
        currentSettings.toolPolicy?.[call.tool] === 'deny'
      )
        throw new Error('workspace_discovery_disabled')
      const authority = await activeMainAgent(db, agentId, Date.now())
      if (authority === undefined) throw new Error('workspace_discovery_forbidden')
      const provenance = await currentRunProvenance(await deps.harness(), context)
      if (provenance === undefined || provenance.entries.length === 0)
        throw new Error('workspace_discovery_forbidden')
      const origin = await mutationInputs(
        await deps.harness(),
        context,
        provenance.entries,
        mutationResume(api),
      )
      if (!origin?.length || !(origin.every(delegatedRequest) || origin.every(operatorInput)))
        throw new Error('workspace_discovery_forbidden')
      return {
        generation: authority.generation,
        submissionIds: provenance.submissionIds.join(','),
        entryIds: origin.map((entry) => entry.id).join(','),
      }
    }
    const initial = await authorize()
    const result =
      call.tool === 'discover_workspaces'
        ? await discoverWorkspaces(deps.env, db, call.input)
        : call.tool === 'workspace_overview'
          ? await workspaceOverview(deps.env, db, call.input.workspaceId)
          : await workspaceStatus(deps.env, db, call.input.workspaceId)
    const final = await authorize()
    if (
      final.generation !== initial.generation ||
      final.submissionIds !== initial.submissionIds ||
      final.entryIds !== initial.entryIds
    )
      throw new Error('workspace_discovery_forbidden')
    return JSON.stringify(result)
  }
}
