/**
 * Tool permission classifier (`allow`, `ask`, `auto`, `deny`) and non-blocking deferred tool
 * execution wrapper. High-risk or `ask`-gated calls persist a pending approval and return a
 * non-error `{ status: 'deferred', approvalId }` payload so the agent stays responsive.
 *
 * @see docs/agents.md — Tool approvals
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentPermissions, AgentSettings } from '../protocol.ts'
import { defaultToolPolicy } from './runtime/tool-permissions.ts'
import { toolRefusal } from './runtime/restrictions.ts'
import type { Context } from '@earendil-works/chord/context'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { approvalNotice, type MutationResume } from './approval-resume.ts'
import type { JsonValue } from '@earendil-works/chord'
import type { TSchema } from 'typebox'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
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
import { scheduledCreationReplay } from './scheduling.service.ts'
import { outboxReplay } from './outbox.service.ts'
import { recordNotification } from './notifications.service.ts'
import type { ReadToolSettings } from './runtime/restrictions.ts'

/** Risk level assigned by the auto-mode classifier before tool execution. */
type ToolRisk = 'low' | 'high'

/** Runtime dependencies required to enforce tool approval policies. */
export interface PermissionDeps {
  local: () => Promise<LocalDb>
  serialize: <T>(operation: () => Promise<T>) => Promise<T>
  settings: ReadToolSettings
  onDeferred?: () => Promise<void>
  /** Approval clock; defaults to the wall clock. Dev e2e overrides it via env (see env.ts). */
  now?: () => number
  /** Read the exact committed task checkpoint result, never permission to perform a write. */
  taskWriteReceipt?: (slug: string, taskId: string) => Promise<string | undefined>
  inputs?: (context: Context) => Promise<readonly EntryRecord[] | undefined>
  archivedEntry?: MutationResume['archivedEntry']
  configVersion?: () => number
  toolDigest?: string
  /**
   * Checks a call before it is deferred, so one that cannot succeed fails without asking the
   * operator. Returns words added to the approval reason and a binding: what the call would do
   * beyond its arguments. An approval is consumed only while the binding is unchanged, and the
   * call reads the approved one back with {@link approvedBinding}. `committed` says this same
   * task's call already took effect under an approval that was consumed before its result was
   * saved; the replayed call then runs without one and returns what it did.
   */
  precheck?: (
    toolName: string,
    args: unknown,
    api: ToolExecutionApi,
  ) => Promise<{ detail: string; binding: string; committed?: boolean } | undefined>
}

// A retry of a committed task reads its receipt, never permission to execute new work.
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

/** Return original provenance only for this approved tool invocation. */
export function mutationResume(api: ToolExecutionApi) {
  return mutationResumes.get(api)
}

/** These tools derive authority from the adopted input, not an approval notification. */
function requiresEligibleRetry(tool: string): boolean {
  return [
    'contact_agent',
    'schedule_task',
    'update_scheduled_task',
    'cancel_scheduled_task',
  ].includes(tool)
}

/** Consume a gated mutation's approval only after its own execution authority checks. */
export function consumeMutationApproval(api: ToolExecutionApi): void {
  mutationApprovals.get(api)?.()
}

/** The binding of the approval that let this execution run, when its precheck gave one. */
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

/**
 * Pure risk classifier for `toolPolicy: { [tool]: 'auto' }`:
 * - Read-only informational tools are `low` risk and execute automatically.
 * - Mutating, code-executing, peer-contacting, or non-read-only MCP tools are `high` risk and
 *   defer for explicit operator approval.
 */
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

// A later transport/loader check must know whether this invocation actually obtained approval.
const execution = new AsyncLocalStorage<{
  name: string
  approved: boolean
  agentPermissions?: AgentPermissions
}>()

export function approvedAgentPermissions(): AgentPermissions | undefined {
  return execution.getStore()?.agentPermissions
}

/** Recheck authority after a yield without re-consuming a one-shot approval. */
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

/** Wrap a tool registration so `'ask'` and high-risk `'auto'` calls defer instead of blocking. */
export function wrapToolWithPermissions<TParameters extends TSchema, TDetails extends JsonValue>(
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
          { name: tool.name, approved, ...(agentPermissions && { agentPermissions }) },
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
      const inputs = await deps.inputs?.(context)
      const notice = approvalNotice(inputs)
      const resumed = notice && getDeferredCall(await deps.local(), notice.approvalId, Date.now())
      if (resumed?.toolName !== tool.name && !needsApproval(applied, tool.name)) return run(false)
      const scoped = requiresEligibleRetry(tool.name)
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
        const candidate = notice
          ? resumed
          : approvedCall(local, tool.name, argumentsJson, now, digest)
        const match = candidate && getDeferredCall(local, candidate.approvalId, now)
        const inputEntries =
          scoped &&
          (resumed?.toolName === tool.name
            ? resumed.inputEntries
            : inputs && JSON.stringify(inputs.map(({ id }) => id)))
        if (
          match?.state === 'approved' &&
          match.expiresAt > now &&
          match.toolName === tool.name &&
          match.argumentsJson === argumentsJson &&
          match.toolDigest === digest &&
          (match.decisionVersion === null || match.decisionVersion === deps.configVersion?.()) &&
          (!notice || !scoped || inputEntries)
        ) {
          const consume = () => {
            if (
              (match.decisionVersion !== null &&
                match.decisionVersion !== deps.configVersion?.()) ||
              !consumeApprovalById(local, match.approvalId, deps.now?.() ?? Date.now())
            )
              throw new Error('approval_unavailable')
          }
          if (scoped) {
            if (notice && inputEntries)
              mutationResumes.set(api, {
                entryId: notice.entryId,
                inputEntries,
                archivedEntry: deps.archivedEntry,
              })
            mutationApprovals.set(api, consume)
          } else consume()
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
                'Tool execution deferred for non-blocking operator approval. Do not retry this tool call in this turn; inform the operator and continue any unrelated work.',
            }),
          },
        ],
      }
    },
  }
}

/** Apply {@link wrapToolWithPermissions} to every tool in an extension registration list. */
export function wrapToolsWithPermissions(
  tools: readonly ToolRegistration[],
  deps: PermissionDeps,
): ToolRegistration[] {
  return tools.map((tool) => wrapToolWithPermissions(tool, deps))
}
