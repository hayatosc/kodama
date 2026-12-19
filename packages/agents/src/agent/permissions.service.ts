import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentPermissions, AgentSettings } from '../protocol.ts'
import { defaultToolPolicy } from './runtime/tool-permissions.ts'
import { toolRefusal } from './runtime/restrictions.ts'
import type { Context } from '@earendil-works/chord/context'
import type { currentRunProvenance } from './runtime/inputs.ts'
import { approvalNotice, steeredApprovals, type MutationResume } from './approval-resume.ts'
import type { JsonValue } from '@earendil-works/chord'
import type { Schema } from '@earendil-works/pi-schema'
import type { RecordChat } from './local-db/chat.repository.ts'
import type { SubmissionId, ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { stableArgsJson } from '../lib/stable-args-json.ts'
import { sha256Hex } from '../lib/hash.ts'
import {
  approvedCall,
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
  precheck?: (
    toolName: string,
    args: unknown,
    api: ToolExecutionApi,
  ) => Promise<{ detail: string; binding: string; committed?: boolean } | undefined>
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
const mutationApprovals = new WeakMap<ToolExecutionApi, () => void>()

const mutationResumes = new WeakMap<ToolExecutionApi, MutationResume>()

export function mutationResume(api: ToolExecutionApi) {
  return mutationResumes.get(api)
}

function scheduleMutation(tool: string): boolean {
  return ['schedule_task', 'update_scheduled_task', 'cancel_scheduled_task'].includes(tool)
}

export function consumeMutationApproval(api: ToolExecutionApi): void {
  mutationApprovals.get(api)?.()
}

export function approvedBinding(api: ToolExecutionApi): string | undefined {
  return approvedBindings.get(api)
}

const LOW_RISK_TOOLS = new Set([
  'current_time',
  'web_search',
  'web_fetch',
  'list_contacts',
  'contact_status',
  'contact_result',
  'discover_agents',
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
])

const HIGH_RISK_TOOLS = new Set([
  'execute_code',
  'contact_agent',
  'delete_artifact',
  'create_artifact',
  'schedule_task',
  'update_scheduled_task',
  'cancel_scheduled_task',
  'mcp_registration',
  'create_agent',
])

export function classifyToolRisk(
  toolName: string,
  _args: unknown,
  isReadOnlyMcp?: boolean,
): ToolRisk {
  if (LOW_RISK_TOOLS.has(toolName)) return 'low'
  if (HIGH_RISK_TOOLS.has(toolName)) return 'high'
  if (toolName.startsWith('mcp_')) {
    return isReadOnlyMcp === true ? 'low' : 'high'
  }
  return 'high'
}

function needsApproval(settings: AgentSettings | undefined, name: string): boolean {
  const policy = settings?.toolPolicy?.[name] ?? defaultToolPolicy(name)
  if (policy !== 'auto') return policy === 'ask'
  const selected = settings?.mcp?.find((tool) => tool.modelName === name)
  return (
    classifyToolRisk(name, undefined, selected !== undefined && selected.readOnly !== false) ===
    'high'
  )
}

const execution = new AsyncLocalStorage<{
  trace: { taskId: number; submissionIds: readonly SubmissionId[] }
  name: string
  approved: boolean
  agentPermissions?: AgentPermissions
}>()

/** Pi owns these IDs; provider-supplied call IDs can contain arbitrary text. */
export function currentToolTrace() {
  return execution.getStore()?.trace
}

export function approvedAgentPermissions(): AgentPermissions | undefined {
  return execution.getStore()?.agentPermissions
}

export function assertExecutionPermission(
  settings: AgentSettings | undefined,
  toolName?: string,
): void {
  const call = execution.getStore()
  const name = toolName ?? call?.name
  if (!name) return
  const reason = toolRefusal(settings, name, 'working')
  if (reason) throw new Error(reason)
  if (needsApproval(settings, name) && !(call?.name === name && call.approved))
    throw new Error('approval_required')
}

export function wrapToolWithPermissions<TParameters extends Schema, TDetails extends JsonValue>(
  tool: ToolRegistration<TParameters, TDetails>,
  deps: PermissionDeps,
): ToolRegistration<TParameters, TDetails> {
  return {
    ...tool,
    execute: async (args, api, context) => {
      const applied = await deps.settings()
      const policy = applied?.toolPolicy?.[tool.name] ?? defaultToolPolicy(tool.name)
      const refusal = toolRefusal(applied, tool.name, 'working')
      if (refusal) throw new Error(refusal)
      const run = (approved: boolean, agentPermissions?: AgentPermissions) =>
        execution.run(
          {
            name: tool.name,
            approved,
            trace: { taskId: api.taskId, submissionIds: provenance?.submissionIds ?? [] },
            ...(agentPermissions && { agentPermissions }),
          },
          async () => {
            assertExecutionPermission(await deps.settings())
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
      const steered = steeredApprovals(provenance?.entries)
      const inputs = steered?.inputs ?? provenance?.entries
      const notice = approvalNotice(provenance?.entries)
      const resumed = notice && getDeferredCall(await deps.local(), notice.approvalId, Date.now())
      if (resumed?.toolName !== tool.name && !needsApproval(applied, tool.name)) return run(false)
      const scoped = tool.name === 'contact_agent' || scheduleMutation(tool.name)
      if (scoped && resumed?.toolName === tool.name && resumed.inputEntries === null) {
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
      if (tool.name === 'task_write' && typeof args.slug === 'string') {
        const receipt = await deps.taskWriteReceipt?.(args.slug, String(api.taskId))
        if (receipt !== undefined) return { output: [{ type: 'text', text: receipt }] }
      }
      const check = await deps.precheck?.(tool.name, args, api)
      if (check?.committed === true) return run(true)
      const base =
        policy === 'ask'
          ? `Tool ${tool.name} requires operator approval before execution`
          : `Auto-mode policy deferred high-risk call to ${tool.name} for operator approval`
      const reason = check ? `${base}. ${check.detail}` : base
      const argumentsJson = stableArgsJson(args)
      const digest =
        [deps.toolDigest, check?.binding].filter((part) => part !== undefined).join(':') || null
      const sourceTask = `${String(api.taskId)}:${await sha256Hex(`${digest ?? ''}:${argumentsJson}`)}`
      const outcome = await deps.serialize(async () => {
        const local = await deps.local()
        const now = deps.now?.() ?? Date.now()
        // Identical calls can be pending on different turns. A steered retry
        // must not spend another turn's approval or inherit its permission preset.
        const exact = (row: ReturnType<typeof getDeferredCall>) =>
          row?.state === 'approved' &&
          row.expiresAt > now &&
          row.toolName === tool.name &&
          row.argumentsJson === argumentsJson &&
          row.toolDigest === digest &&
          (row.decisionVersion === null || row.decisionVersion === deps.configVersion?.())
        const lookup = () => {
          if (notice) return getDeferredCall(local, notice.approvalId, now)
          if (steered) {
            for (const decision of steered.notices) {
              const row = getDeferredCall(local, decision.approvalId, now)
              if (row && exact(row) && row.inputEntries === JSON.stringify([decision.ownerEntryId]))
                return row
            }
            return undefined
          }
          const candidate = approvedCall(local, tool.name, argumentsJson, now, digest)
          return candidate && getDeferredCall(local, candidate.approvalId, now)
        }
        const match = lookup()
        // A follow-up schedule change needs its own approval, but its provenance is
        // the original request, not the system event that resumed the first change.
        const scheduleFollowUp =
          match?.state === 'consumed' &&
          scheduleMutation(match.toolName) &&
          scheduleMutation(tool.name)
        const inputEntries =
          scoped && notice && match && (match.toolName === tool.name || scheduleFollowUp)
            ? match.inputEntries
            : inputs && JSON.stringify(inputs.map(({ id }) => id))
        if (match && exact(match) && (!notice || !scoped || inputEntries)) {
          const consume = () => {
            if (
              (match.decisionVersion !== null &&
                match.decisionVersion !== deps.configVersion?.()) ||
              !consumeApprovalById(local, match.approvalId, deps.now?.() ?? Date.now())
            )
              throw new Error('approval_unavailable')
          }
          if (scoped) {
            const decision =
              notice ?? steered?.notices.find((item) => item.approvalId === match.approvalId)
            if (decision && inputEntries)
              mutationResumes.set(api, {
                entryId: decision.entryId,
                inputEntries,
                archivedEntry: deps.archivedEntry,
              })
          }
          if (scoped || deps.toolDigest) mutationApprovals.set(api, consume)
          else consume()
          return { kind: 'approved' as const, agentPermissions: match.agentPermissions }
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
      if (outcome.kind === 'approved') {
        if (check) approvedBindings.set(api, check.binding)
        return run(true, outcome.agentPermissions)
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
        output: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'deferred',
              ...(tool.name === 'contact_agent' && check ? { agentId: check.binding } : {}),
              approvalId: outcome.row.approvalId,
              toolName: tool.name,
              reason,
              message:
                'Tool execution deferred for non-blocking operator approval. Continue unrelated work. Do not retry unless a host approval event requests the exact call; it can arrive after a tool batch in this turn.',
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
