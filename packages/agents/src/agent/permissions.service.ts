import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentSettings, CreateAgentOverrides } from '../protocol.ts'
import { defaultToolPolicy, highRiskTools } from './runtime/tool-permissions.ts'
import { toolRefusal } from './runtime/restrictions.ts'
import type { Context } from '@earendil-works/chord/context'
import { activateGrant, hasGrant, offerApproval } from './local-db/approval-grants.repository.ts'
import { delegatedRequest, operatorInput, peerInput } from './runtime/inputs.ts'
import type { currentRunProvenance } from './runtime/inputs.ts'
import {
  approvalNotice,
  isPeerApproval,
  steeredApprovals,
  type MutationResume,
} from './approval-resume.ts'
import type { RecordChat } from './local-db/chat.repository.ts'
import type { SubmissionId, ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { choicePrompt, readSelection } from './choices.ts'
import { stableArgsJson } from '../lib/stable-args-json.ts'
import { sha256Hex } from '../lib/hash.ts'
import {
  approvedCall,
  peerApprovalPrefix,
  consumeApprovalById,
  getDeferredCall,
  createDeferredCall,
} from './local-db/deferred.repository.ts'
import type { LocalDb } from './local-db/local.ts'
import { contactReplay, contactView } from './local-db/contacts.repository.ts'
import { cancellationReplay } from './local-db/scheduled-tasks.repository.ts'
import { scheduledCreationReplay } from './scheduling/scheduling.service.ts'
import { outboxReplay } from './outbox.service.ts'
import { recordNotification } from './notifications.service.ts'
import type { ReadToolSettings } from './runtime/restrictions.ts'
import { WORKSPACE_DISCOVERY_TOOLS } from '../lib/workspace-discovery-tools.ts'
import { HANDOFF_TOOLS } from '../lib/handoff-tools.ts'

type ToolRisk = 'low' | 'high'

export interface PermissionDeps {
  local: () => Promise<LocalDb>
  serialize: <T>(operation: () => Promise<T>) => Promise<T>
  settings: ReadToolSettings
  onDeferred?: () => Promise<void>
  now?: () => number
  taskWriteReceipt?: (slug: string, taskId: string) => Promise<string | undefined>
  provenance?: (context: Context) => ReturnType<typeof currentRunProvenance>
  recordChat?: RecordChat
  archivedEntry?: MutationResume['archivedEntry']
  configVersion?: () => number
  toolDigest?: string
  beforeTool?: (toolName: string, args?: unknown) => Promise<void>
  beforeConsume?: (toolName: string, args?: unknown) => Promise<void>
  automaticMcpWrite?: (args: unknown) => Promise<boolean>
  precheck?: (
    toolName: string,
    args: unknown,
    api: ToolExecutionApi,
  ) => Promise<
    | {
        detail: string
        binding: string
        committed?: boolean
        elevation?: boolean
      }
    | undefined
  >
}

function mutationReceipt(db: LocalDb, tool: string, task: string, args: unknown) {
  if (tool === 'send_outbox') return outboxReplay(db, task)
  if (tool === 'cancel_scheduled_task') {
    return typeof args === 'object' &&
      args !== null &&
      'task_id' in args &&
      typeof args.task_id === 'string'
      ? cancellationReplay(db, task, args.task_id)
      : undefined
  }
  if (tool === 'schedule_task') return scheduledCreationReplay(db, task, args)
  if (typeof args !== 'object' || args === null || !('target' in args) || !('message' in args))
    return undefined
  const row = contactReplay(
    db,
    task,
    JSON.stringify({ target: args.target, message: args.message }),
  )
  return row && contactView(row, true)
}

const approvedBindings = new WeakMap<ToolExecutionApi, string>()
const selections = new WeakMap<ToolExecutionApi, { approvalId: string; indices: number[] }>()
export function approvedSelection(api: ToolExecutionApi) {
  return selections.get(api)
}
const mutationApprovals = new WeakMap<ToolExecutionApi, { id: string; consume: () => void }>()

const mutationResumes = new WeakMap<ToolExecutionApi, MutationResume>()

export function mutationResume(api: ToolExecutionApi) {
  return mutationResumes.get(api)
}

function scheduleMutation(tool: string): boolean {
  return ['schedule_task', 'update_scheduled_task', 'cancel_scheduled_task'].includes(tool)
}

export function mutationApprovalId(api: ToolExecutionApi) {
  return mutationApprovals.get(api)?.id
}

export function consumeMutationApproval(api: ToolExecutionApi): void {
  mutationApprovals.get(api)?.consume()
}

export function approvedBinding(api: ToolExecutionApi): string | undefined {
  return approvedBindings.get(api)
}

// Approval runs contain only the decision, so these tools need the original request.
const OWNER_CHECKED_TOOLS = new Set<string>([...WORKSPACE_DISCOVERY_TOOLS, ...HANDOFF_TOOLS])

const LOW_RISK_TOOLS = new Set([
  'current_time',
  'web_search',
  'web_fetch',
  'list_contacts',
  'contact_status',
  'contact_result',
  'discover_agents',
  ...WORKSPACE_DISCOVERY_TOOLS,
  ...HANDOFF_TOOLS,
  'list_scheduled_tasks',
  'list_artifacts',
  'read_artifact',
  'runtime_info',
  'get_usage',
  'list_approvals',
  'approval_status',
  'memory_list',
  'list_skills',
  'memory_job_status',
  'memory_search',
  'history_search',
  'remember',
  'skill_read',
  'task_read',
  'task_write',
  'send_outbox',
  'execute_code',
  'contact_agent',
  'create_artifact',
  'schedule_task',
  'update_scheduled_task',
  'cancel_scheduled_task',
])

export function classifyToolRisk(
  toolName: string,
  _args: unknown,
  isReadOnlyMcp?: boolean,
): ToolRisk {
  if (LOW_RISK_TOOLS.has(toolName)) return 'low'
  if (highRiskTools.has(toolName)) return 'high'
  if (toolName.startsWith('mcp_')) {
    return isReadOnlyMcp === true ? 'low' : 'high'
  }
  return 'high'
}

function needsApproval(
  settings: AgentSettings | undefined,
  name: string,
  automaticMcpWrite = false,
): boolean {
  const policy = settings?.toolPolicy?.[name] ?? defaultToolPolicy(name)
  if (policy === 'ask') return true
  const selected = settings?.mcp?.find((tool) => tool.modelName === name)
  if (selected) return selected.readOnly === false && !automaticMcpWrite
  return policy === 'auto' && classifyToolRisk(name, undefined) === 'high'
}

const execution = new AsyncLocalStorage<{
  trace: { taskId: number; submissionIds: readonly SubmissionId[] }
  name: string
  approved: boolean
  automaticMcpWrite: boolean
  signal?: AbortSignal
  overrides?: CreateAgentOverrides
}>()

/** Pi owns these IDs; provider-supplied call IDs can contain arbitrary text. */
export function currentToolTrace() {
  return execution.getStore()?.trace
}

export function approvedAgentOverrides(): CreateAgentOverrides | undefined {
  return execution.getStore()?.overrides
}

export function assertExecutionPermission(
  settings: AgentSettings | undefined,
  toolName?: string,
): void {
  const call = execution.getStore()
  call?.signal?.throwIfAborted()
  const name = toolName ?? call?.name
  if (!name) return
  const reason = toolRefusal(settings, name, 'working')
  if (reason) throw new Error(reason)
  if (
    needsApproval(settings, name, call?.name === name && call.automaticMcpWrite) &&
    !(call?.name === name && call.approved)
  )
    throw new Error('approval_required')
}

function approvalReason(base: string, detail: string | undefined, detailOnly: boolean) {
  if (!detail) return base
  return detailOnly ? detail : `${base}. ${detail}`
}

// Pending approvals retain their original review or recheck digest until they expire.
function peerDigest(tool: string, binding: string, resumed: ReturnType<typeof getDeferredCall>) {
  const digest = `${peerApprovalPrefix}${binding}`
  if (resumed?.toolName !== tool) return digest
  const previous = resumed.toolDigest
  if (tool === 'inspect_agent' && previous === `${peerApprovalPrefix}review:${binding}`)
    return previous
  if (
    (tool === 'update_agent_config' || tool === 'write_agent_skill') &&
    previous?.startsWith(`${digest}:recheck:`)
  )
    return previous
  return digest
}

export function wrapToolWithPermissions(
  tool: ToolRegistration,
  deps: PermissionDeps,
): ToolRegistration {
  return {
    ...tool,
    execute: async (args, api, context) => {
      const signal = context.abortSignal
      signal?.throwIfAborted()
      const applied = await deps.settings()
      signal?.throwIfAborted()
      const policy = applied?.toolPolicy?.[tool.name] ?? defaultToolPolicy(tool.name)
      const refusal = toolRefusal(applied, tool.name, 'working')
      if (refusal) throw new Error(refusal)
      await deps.beforeTool?.(tool.name, args)
      signal?.throwIfAborted()
      let automaticMcpWrite = false
      const run = (approved: boolean, overrides?: CreateAgentOverrides, consume?: () => void) =>
        execution.run(
          {
            name: tool.name,
            approved,
            automaticMcpWrite,
            signal,
            trace: { taskId: api.taskId, submissionIds: provenance?.submissionIds ?? [] },
            ...(overrides && { overrides }),
          },
          async () => {
            await deps.beforeConsume?.(tool.name, args)
            assertExecutionPermission(await deps.settings())
            consume?.()
            return tool.execute(args, api, context)
          },
        )
      if (
        tool.name === 'send_outbox' ||
        tool.name === 'schedule_task' ||
        tool.name === 'contact_agent' ||
        tool.name === 'cancel_scheduled_task'
      ) {
        const receipt = mutationReceipt(await deps.local(), tool.name, String(api.taskId), args)
        if (receipt !== undefined)
          return { output: [{ type: 'text', text: JSON.stringify(receipt) }] }
      }
      const provenance = await deps.provenance?.(context)
      signal?.throwIfAborted()
      const peer = provenance?.entries.some((entry) => peerInput(entry) || isPeerApproval(entry))
      const steered = steeredApprovals(provenance?.entries)
      const inputs = steered?.inputs ?? provenance?.entries
      const notice = approvalNotice(provenance?.entries)
      const localDb = notice && (await deps.local())
      const decisions =
        notice && localDb
          ? (notice.ids ?? [notice.approvalId]).map((id) =>
              getDeferredCall(localDb, id, deps.now?.() ?? Date.now()),
            )
          : []
      const resumed = decisions.find((row) => row?.toolName === tool.name) ?? decisions[0]
      const scoped = tool.name === 'contact_agent' || scheduleMutation(tool.name)
      const ownerChecked = OWNER_CHECKED_TOOLS.has(tool.name)
      if (peer && notice && !resumed && (scoped || ownerChecked))
        throw new Error('approval_inputs_unavailable')
      if (
        HANDOFF_TOOLS.some((name) => name === tool.name) &&
        (peer || (!notice && inputs?.some((entry) => !operatorInput(entry))))
      )
        throw new Error('handoff_forbidden')
      if (
        !notice &&
        inputs?.length &&
        WORKSPACE_DISCOVERY_TOOLS.some((name) => name === tool.name) &&
        !inputs.every(delegatedRequest) &&
        !inputs.every(operatorInput)
      )
        throw new Error('workspace_discovery_forbidden')
      if (policy !== 'ask' && deps.automaticMcpWrite)
        automaticMcpWrite = await deps.automaticMcpWrite(args)
      signal?.throwIfAborted()
      const prompt = choicePrompt(tool.name, args, '')
      const automatic =
        !prompt &&
        resumed?.toolName !== tool.name &&
        !needsApproval(applied, tool.name, automaticMcpWrite)
      const fleetMutation =
        tool.name === 'update_agent_config' ||
        tool.name === 'write_agent_skill' ||
        tool.name === 'manage_agent_schedule'
      const mandatoryApproval = tool.name === 'create_agent' || fleetMutation
      const resumeOwner = (approvalId: string, entries: string | null | undefined) => {
        const decision = notice ?? steered?.notices.find((item) => item.approvalId === approvalId)
        if (decision && entries)
          mutationResumes.set(api, {
            entryId: decision.entryId,
            inputEntries: entries,
            archivedEntry: deps.archivedEntry,
          })
      }
      const restoreInputs = ownerChecked || scoped || !!deps.toolDigest || tool.name === 'remember'
      if (restoreInputs && resumed?.inputEntries === null) {
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                status: 'approval_inputs_unavailable',
                message:
                  'The original inputs are missing. Ask the operator to repeat the request in a fresh owner message. Do not retry this call in this turn.',
              }),
            },
          ],
        }
      }
      if (automatic && !mandatoryApproval) {
        if (restoreInputs && resumed) resumeOwner(resumed.approvalId, resumed.inputEntries)
        else if (ownerChecked && steered?.notices.length && steered.inputs.length === 1) {
          const local = await deps.local()
          for (const decision of steered.notices) {
            const row = getDeferredCall(local, decision.approvalId, deps.now?.() ?? Date.now())
            if (
              row?.state !== 'consumed' ||
              row.inputEntries !== JSON.stringify([decision.ownerEntryId])
            )
              continue
            resumeOwner(row.approvalId, row.inputEntries)
            break
          }
        }
        return run(false)
      }
      const slug =
        typeof args === 'object' && args !== null && 'slug' in args && typeof args.slug === 'string'
          ? args.slug
          : undefined
      if (tool.name === 'task_write' && slug !== undefined) {
        const receipt = await deps.taskWriteReceipt?.(slug, String(api.taskId))
        if (receipt !== undefined) return { output: [{ type: 'text', text: receipt }] }
      }
      const check = await deps.precheck?.(tool.name, args, api)
      signal?.throwIfAborted()
      if (check?.committed === true) return run(true)
      if (automatic && !check?.elevation) return run(false)
      const base = check?.elevation
        ? 'Creating this agent would expand permissions and requires operator approval'
        : policy === 'ask'
          ? `Tool ${tool.name} requires operator approval before execution`
          : `Auto-mode policy deferred high-risk call to ${tool.name} for operator approval`
      const detail = approvalReason(base, check?.detail, !!prompt || fleetMutation)
      const reason = peer ? `エージェントからの依頼：${detail}` : detail
      const argumentsJson = stableArgsJson(args)
      const binding = [deps.toolDigest, check?.binding]
        .filter((part) => part !== undefined)
        .join(':')
      const digest = peer ? peerDigest(tool.name, binding, resumed) : binding || null
      const sourceTask = `${String(api.taskId)}:${await sha256Hex(`${digest ?? ''}:${argumentsJson}`)}`
      const owner =
        !notice && !steered && provenance?.entries.length && provenance.entries.every(operatorInput)
      const continuation = resumed?.state === 'consumed' ? resumed.approvalId : undefined
      const target =
        !prompt &&
        (owner || continuation) &&
        !deps.toolDigest &&
        LOW_RISK_TOOLS.has(tool.name) &&
        !scoped
          ? tool.name
          : undefined
      const grantKey =
        target && (await sha256Hex(JSON.stringify([tool.name, digest, target, policy])))
      const version = deps.configVersion?.()
      const outcome = await deps.serialize(async () => {
        const local = await deps.local()
        signal?.throwIfAborted()
        const now = deps.now?.() ?? Date.now()
        // Identical calls can be pending on different turns. A steered retry
        // must not spend another turn's approval or inherit its permission preset.
        const sameCall = (row: NonNullable<ReturnType<typeof getDeferredCall>>) =>
          row.toolName === tool.name &&
          row.argumentsJson === argumentsJson &&
          row.toolDigest === digest
        const exact = (row: ReturnType<typeof getDeferredCall>) =>
          row?.state === 'approved' &&
          row.expiresAt > now &&
          sameCall(row) &&
          (row.decisionVersion === null || row.decisionVersion === deps.configVersion?.())
        let settled: 'denied' | 'consumed' | undefined
        const lookup = () => {
          if (notice) {
            if (notice.ids) {
              for (const id of notice.ids) {
                const row = getDeferredCall(local, id, now)
                if (!row?.inputEntries || row.inputEntries !== decisions[0]?.inputEntries) continue
                if (exact(row)) return row
                if (sameCall(row) && (row.state === 'denied' || row.state === 'consumed'))
                  settled = row.state
              }
              if (!resumed?.inputEntries || resumed.inputEntries !== decisions[0]?.inputEntries)
                return undefined
            }
            return getDeferredCall(local, resumed?.approvalId ?? notice.approvalId, now)
          }
          if (steered) {
            for (const decision of steered.notices) {
              const row = getDeferredCall(local, decision.approvalId, now)
              if (!row || row.inputEntries !== JSON.stringify([decision.ownerEntryId])) continue
              if (exact(row)) return row
              if (sameCall(row) && (row.state === 'denied' || row.state === 'consumed'))
                settled = row.state
            }
            return undefined
          }
          if (provenance && !owner) return undefined
          const candidate = approvedCall(local, tool.name, argumentsJson, now, digest)
          return candidate && getDeferredCall(local, candidate.approvalId, now)
        }
        const match = lookup()
        if (settled && !exact(match)) return { kind: 'settled' as const, state: settled }
        if (
          (prompt || peer) &&
          match &&
          sameCall(match) &&
          (match.state === 'denied' || match.state === 'consumed')
        )
          return { kind: 'settled' as const, state: match.state }
        const inputEntries =
          notice && match
            ? match.inputEntries
            : inputs && JSON.stringify(inputs.map(({ id }) => id))
        if (match && exact(match) && (!notice || !scoped || inputEntries)) {
          if (prompt?.kind === 'question') throw new Error('Question already answered')
          if (prompt)
            selections.set(api, {
              approvalId: match.approvalId,
              indices: readSelection(match.operatorNote, prompt.choices.length),
            })
          const consume = () =>
            local.transactionSync(() => {
              signal?.throwIfAborted()
              if (
                (match.decisionVersion !== null &&
                  match.decisionVersion !== deps.configVersion?.()) ||
                !consumeApprovalById(local, match.approvalId, deps.now?.() ?? Date.now())
              )
                throw new Error('approval_unavailable')
              activateGrant(local, match.approvalId)
            })
          if (scoped) resumeOwner(match.approvalId, inputEntries)
          else if (ownerChecked || deps.toolDigest || tool.name === 'remember')
            resumeOwner(match.approvalId, match.inputEntries)
          const consumeOnMutation =
            scoped || !!deps.toolDigest || tool.name === 'execute_code' || tool.name === 'remember'
          if (consumeOnMutation) mutationApprovals.set(api, { id: match.approvalId, consume })
          return {
            kind: 'approved' as const,
            overrides: match.overrides,
            consume: consumeOnMutation ? undefined : consume,
          }
        }
        if (
          grantKey &&
          version !== undefined &&
          version === deps.configVersion?.() &&
          hasGrant(local, grantKey, version, now, continuation)
        ) {
          if (restoreInputs && resumed) resumeOwner(resumed.approvalId, resumed.inputEntries)
          return { kind: 'approved' as const, overrides: undefined }
        }
        const row = createDeferredCall(
          local,
          {
            toolName: tool.name,
            toolDigest: digest,
            ...(inputEntries ? { inputEntries } : {}),
            argumentsJson,
            reason,
            sourceTask,
          },
          now,
        )
        if (owner && target && grantKey && version !== undefined && row.state === 'pending')
          offerApproval(local, row.approvalId, grantKey, target, version)
        recordNotification(
          local,
          {
            source: 'approval',
            sourceId: row.approvalId,
            outcome: 'succeeded',
            summary: `Approval requested for ${tool.name}`,
            details: `${reason}\nArguments: ${argumentsJson.slice(0, 500)}`,
            artifactIds: [],
          },
          now,
        )
        return { kind: 'deferred' as const, row }
      })
      if (outcome.kind === 'settled') {
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                status: outcome.state,
                message: 'This call was already decided. Do not retry it.',
              }),
            },
          ],
        }
      }
      if (outcome.kind === 'approved') {
        if (check) approvedBindings.set(api, check.binding)
        return run(true, outcome.overrides, outcome.consume)
      }
      if (provenance) {
        deps.recordChat?.(provenance.submissionIds, {
          message: 'chat.deferred',
          tool: deps.toolDigest ? 'mcp' : tool.name,
          approvalId: outcome.row.approvalId,
          taskId: api.taskId,
        })
      }
      await deps.onDeferred?.()
      return {
        control: { terminate: true },
        output: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'deferred',
              ...(prompt && {
                choiceKind: prompt.kind,
                question: prompt.kind === 'instructions' ? reason : prompt.question,
              }),
              ...(tool.name === 'contact_agent' && check ? { agentId: check.binding } : {}),
              approvalId: outcome.row.approvalId,
              toolName: tool.name,
              reason,
              message:
                'The host shows the approval request. Do not announce it or retry unless a host approval event requests the exact call. Continue unrelated work only.',
            }),
          },
        ],
      }
    },
  }
}

export function wrapToolsWithPermissions(
  tools: readonly ToolRegistration[],
  deps: PermissionDeps,
): ToolRegistration[] {
  return tools.map((tool) => wrapToolWithPermissions(tool, deps))
}
