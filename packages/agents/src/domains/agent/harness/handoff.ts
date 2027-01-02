import type { HandoffToolHandler } from '../../capabilities/handoff.ts'
import { managementDb } from '../../registry/db.ts'
import { activeMainAgent } from '../../registry/main-agent.ts'
import { createAgentModels } from '../../model-catalog/models.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { confirmHandoff, handoffReceipts, proposeHandoff } from '../../workspaces/handoff.ts'
import { openaiBaseUrl } from '../../../env.ts'
import { parseInput } from '../../../protocol/validation/common.ts'
import {
  HandoffConfirmRequestSchema,
  HandoffKeySchema,
  HandoffProposalInputSchema,
} from '../../../protocol/validation/handoffs.ts'
import { mutationInputs } from '../approvals/approval-resume.ts'
import { mutationResume } from '../approvals/permissions.ts'
import { assertAllowed } from '../runtime/guard.ts'
import { currentRunProvenance, operatorInput } from '../../../protocol/input-provenance.ts'
import type { AgentHarnessDeps } from './deps.ts'

export function createHandoffHandler(deps: AgentHarnessDeps): HandoffToolHandler {
  return async (call, api, context) => {
    assertAllowed(deps.refusal)
    const settings = await deps.toolSettings()
    if (!settings?.tools.includes(call.tool) || settings.toolPolicy?.[call.tool] === 'deny')
      throw new Error('handoff_disabled')
    const db = managementDb(deps.env.MANAGEMENT_DB)
    const agentId = deps.agentId()
    const authorize = async () => {
      const currentSettings = await deps.toolSettings()
      if (
        !currentSettings?.tools.includes(call.tool) ||
        currentSettings.toolPolicy?.[call.tool] === 'deny'
      )
        throw new Error('handoff_disabled')
      const active = await activeMainAgent(db, agentId, Date.now())
      if (active === undefined) throw new Error('handoff_forbidden')
      const provenance = await currentRunProvenance(await deps.harness(), context)
      if (provenance === undefined || provenance.entries.length === 0)
        throw new Error('handoff_forbidden')
      const origin = await mutationInputs(
        await deps.harness(),
        context,
        provenance.entries,
        mutationResume(api),
      )
      const inputs = origin?.map((entry) => operatorInput(entry)) ?? []
      if (inputs.length === 0 || inputs.some((input) => input === undefined))
        throw new Error('handoff_forbidden')
      const last = inputs[inputs.length - 1]
      if (last === undefined) throw new Error('handoff_forbidden')
      const rewrites = inputs.flatMap((input) => input?.handoffRewrite ?? [])
      if (
        rewrites.length &&
        (call.tool === 'confirm_handoff' || rewrites.length !== 1 || !last.handoffRewrite)
      )
        throw new Error('handoff_confirmation_required')
      const sourceRequestId = last.requestId ?? provenance.submissionIds.join(',')
      const fingerprint = [
        active.generation,
        provenance.submissionIds.join(','),
        inputs.map((input) => input?.requestId ?? '').join(','),
        last.content,
      ].join('\n')
      return {
        fingerprint,
        authority: {
          sourceAgentId: agentId,
          sourceRequestId,
          sourceSubmissionIds: provenance.submissionIds.map(String),
          mainAgentId: active.agentId,
          mainGeneration: active.generation,
          sourceInputContent: last.content,
          ...(last.handoffRewrite && { rewrite: last.handoffRewrite }),
        },
      }
    }
    const initial = await authorize()
    const callInput: ManagementCall = {
      env: deps.env,
      db,
      models: createAgentModels(deps.credentials, openaiBaseUrl(deps.env)),
      source: 'operator',
      now: Date.now(),
    }
    const result =
      call.tool === 'propose_handoff'
        ? await proposeHandoff(
            { ...callInput, now: Date.now() },
            {
              sourceAgentId: initial.authority.sourceAgentId,
              sourceRequestId: initial.authority.sourceRequestId,
              sourceSubmissionIds: initial.authority.sourceSubmissionIds,
              mainAgentId: initial.authority.mainAgentId,
              mainGeneration: initial.authority.mainGeneration,
              ...(initial.authority.rewrite && { rewrite: initial.authority.rewrite }),
            },
            parseInput(HandoffProposalInputSchema, call.input),
          )
        : call.tool === 'confirm_handoff'
          ? await (() => {
              const request = parseInput(HandoffConfirmRequestSchema, {
                ...(call.input.expectedRevision === undefined
                  ? {}
                  : { expectedRevision: call.input.expectedRevision }),
                explicitInput: true,
              })
              return confirmHandoff(
                callInput,
                parseInput(HandoffKeySchema, call.input.handoffKey),
                {
                  ...request,
                  authority: {
                    sourceAgentId: initial.authority.sourceAgentId,
                    sourceRequestId: initial.authority.sourceRequestId,
                    sourceInputContent: initial.authority.sourceInputContent,
                  },
                },
              )
            })()
          : await handoffReceipts(
              db,
              initial.authority.sourceAgentId,
              initial.authority.sourceRequestId,
            )
    const final = await authorize()
    if (final.fingerprint !== initial.fingerprint) throw new Error('handoff_forbidden')
    return JSON.stringify(result)
  }
}
