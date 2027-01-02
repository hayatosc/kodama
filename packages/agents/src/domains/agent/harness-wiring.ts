import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineExtension, section } from '@earendil-works/pi-durable'
import type { Harness, HarnessOptions, SubmissionId } from '@earendil-works/pi-durable'
import { managementDb } from '../registry/db.ts'
import { agentRowByObjectName, resolveAgentRef } from '../registry/registry.ts'
import { devClockNowMs, type AgentEnv } from '../../env.ts'
import { createMcpRegistrationCall } from '../mcp/registration/chat-input.ts'
import { archivedEntryById } from '../memory/archive/reader.ts'
import { memoryDb } from '../memory/store/db.ts'
import { statusTools } from './runtime/status.ts'
import { downloadArtifact } from './artifacts.ts'
import { createAgentOptions } from './config.ts'
import { checkAgentFromChat } from './create-agent.ts'
import { checkFleetInspection, checkFleetMutation, isFleetMutationTool } from './fleet.ts'
import { createArtifactHandler } from './harness/artifacts.ts'
import { createCodeHandler } from './harness/code.ts'
import { createAgentHandler } from './harness/create-agent.ts'
import { createFleetHandler } from './harness/fleet.ts'
import { createHandoffHandler } from './harness/handoff.ts'
import { createOutboxHandler } from './harness/outbox.ts'
import { createScheduleHandler } from './harness/schedule.ts'
import { createWebHandler } from './harness/web.ts'
import { createWorkspaceDiscoveryHandler } from './harness/workspace-discovery.ts'
import type { AgentHarnessDeps, PermissionWiringDeps } from './harness/deps.ts'
import type { UsageAttribution } from '../object-storage/usage.ts'
import { createWorkingMemoryExtension } from './extensions/memory.ts'
import { createOutboxExtension } from './extensions/outbox.ts'
import { wrapToolsWithPermissions, type PermissionDeps } from './approvals/permissions.ts'
import { CONFIG_VERSION_KEY, toolSettings } from './runtime/config-apply.ts'
import { attachmentExtension } from './runtime/attachments.ts'
import { backgroundContextExtension } from './runtime/background-context.ts'
import { chatDiagnosticsExtension } from './runtime/diagnostics.ts'
import { currentRunProvenance, peerInput } from '../../protocol/input-provenance.ts'
import { toolGuardExtension } from './runtime/guard.ts'
import { USAGE_CONTEXT_KEY } from './runtime/usage.ts'
import { rearmScheduling } from './scheduling/scheduling.ts'

export function createPermissionDeps(deps: PermissionWiringDeps): PermissionDeps {
  return {
    local: deps.local,
    serialize: (operation) => deps.serial(operation),
    settings: async () => toolSettings(deps.storage),
    now: () => devClockNowMs(deps.env),
    recordChat: deps.recordChat,
    provenance: async (invocation) => currentRunProvenance(await deps.harness(), invocation),
    archivedEntry: (id) =>
      archivedEntryById(memoryDb(deps.env.MEMORY_DB), deps.env.ARCHIVE, deps.agentId(), id),
    configVersion: () => deps.storage.kv.get<number>(CONFIG_VERSION_KEY) ?? 0,
    onDeferred: async () => rearmScheduling(await deps.local(), deps.storage),
    precheck: async (toolName, args, api) => {
      if (toolName === 'inspect_agent') return checkFleetInspection(deps.env, deps.agentId(), args)
      if (
        toolName === 'contact_agent' &&
        typeof args === 'object' &&
        args !== null &&
        'target' in args &&
        typeof args.target === 'string'
      ) {
        const target = await resolveAgentRef(managementDb(deps.env.MANAGEMENT_DB), args.target)
        return {
          binding: target.agentId,
          detail: `Contact agent ${target.agentId}`,
        }
      }
      if (isFleetMutationTool(toolName)) {
        return checkFleetMutation(deps.env, deps.agentId(), toolName, args, String(api.taskId))
      }
      if (toolName !== 'create_agent') return undefined
      const applied = await deps.toolSettings()
      if (!applied) return undefined
      return checkAgentFromChat(deps.env, deps.agentId(), applied, args, String(api.taskId))
    },
  }
}

export function buildAgentHarnessOptions(deps: AgentHarnessDeps): HarnessOptions {
  return createAgentOptions(
    deps.env,
    [
      deps.mcpExtension,
      backgroundContextExtension(deps.harness, deps.local),
      attachmentExtension(async (id) =>
        downloadArtifact(await deps.local(), deps.env.ARCHIVE, deps.agentId(), id),
      ),
      chatDiagnosticsExtension(deps.recordChat, deps.harness),
      defineExtension({
        name: 'kodama-identity',
        sections: [
          section('identity', async () => {
            const row = await agentRowByObjectName(
              managementDb(deps.env.MANAGEMENT_DB),
              deps.agentId(),
            )
            if (!row) return undefined
            return row.slug
              ? `Your current name is "${row.displayName}" (slug: ${row.slug}).`
              : `Your current name is "${row.displayName}".`
          }),
        ],
      }),
      defineExtension({
        name: 'kodama-status',
        tools: wrapToolsWithPermissions(
          statusTools(deps.env, deps.permissions).filter(
            (tool) => deps.workTools === undefined || deps.workTools.has(tool.name),
          ),
          deps.permissions,
        ),
      }),
      createWorkingMemoryExtension(
        deps.workingMemory(),
        deps.harness,
        deps.permissions,
        deps.workTools,
      ),
      createOutboxExtension(deps.local),
      toolGuardExtension(deps.refusal, deps.toolSettings, 'working', deps.onToolBlocked),
    ],
    deps.refusal,
    deps.credentials,
    deps.contactTool,
    createWebHandler(deps),
    createScheduleHandler(deps),
    createCodeHandler(deps),
    createArtifactHandler(deps),
    deps.registry,
    createMcpRegistrationCall(deps.env, deps.agentId(), deps.harness, deps.assertToolAllowed),
    createOutboxHandler(deps),
    deps.permissions,
    createAgentHandler(deps),
    createFleetHandler(deps),
    createWorkspaceDiscoveryHandler(deps),
    createHandoffHandler(deps),
    deps.workTools,
    deps.outboxQuestionOnly === true,
  )
}

export async function resolveUsageAttribution(deps: {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  harness: () => Promise<Harness>
}): Promise<UsageAttribution & { submissionIds?: readonly SubmissionId[] }> {
  const active = deps.storage.kv.get<UsageAttribution>(USAGE_CONTEXT_KEY)
  if (active?.jobId) return active
  const provenance = await currentRunProvenance(await deps.harness(), BACKGROUND_CONTEXT)
  if (
    provenance &&
    provenance.entries.some((entry) =>
      [
        'pi.user',
        'kodama.operator-message',
        'kodama.agent-message',
        'kodama.scheduled-message',
        'kodama.event-message',
        'kodama.mcp-notice',
      ].includes(entry.kind),
    )
  ) {
    const inputs = provenance.entries
    const owner = inputs.some(
      (entry) => entry.kind === 'pi.user' || entry.kind === 'kodama.operator-message',
    )
    const peer = inputs.some(peerInput)
    return {
      chargedAgentId: deps.agentId(),
      actorKind: owner ? 'user' : peer ? 'agent' : 'system',
      submissionIds: provenance.submissionIds,
    }
  }
  if (active) return active
  const agent = await agentRowByObjectName(managementDb(deps.env.MANAGEMENT_DB), deps.agentId())
  if (!agent) throw new Error('Agent is not registered')
  return { chargedAgentId: agent.agentId, actorKind: 'system' }
}
