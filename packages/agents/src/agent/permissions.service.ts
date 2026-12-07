/**
 * Tool permission classifier (`allow`, `ask`, `auto`, `deny`) and non-blocking deferred tool
 * execution wrapper. High-risk or `ask`-gated calls persist a pending approval and return a
 * non-error `{ status: 'deferred', approvalId }` payload so the agent stays responsive.
 *
 * @see docs/agents.md — Tool approvals
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentSettings } from '../protocol.ts'
import { defaultToolPolicy } from './runtime/tool-permissions.ts'
import { toolRefusal } from './runtime/restrictions.ts'
import type { JsonValue } from '@earendil-works/chord'
import type { TSchema } from '@earendil-works/pi-ai'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { sha256Hex } from '../lib/hash.ts'
import {
  approvedCall,
  consumeApprovedCall,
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
export type ToolRisk = 'low' | 'high'

/** Runtime dependencies required to enforce tool approval policies. */
export interface PermissionDeps {
  local: () => Promise<LocalDb>
  serialize: <T>(operation: () => Promise<T>) => Promise<T>
  settings: ReadToolSettings
  onDeferred?: () => Promise<void>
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

/** These tools derive authority from the adopted input, not an approval notification. */
export function requiresEligibleRetry(tool: string): boolean {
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

function normalizeForJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForJson)
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = []
    for (const key of Object.keys(value).sort()) {
      const entry = Object.getOwnPropertyDescriptor(value, key)?.value
      if (entry !== undefined) entries.push([key, normalizeForJson(entry)])
    }
    return Object.fromEntries(entries)
  }
  return value
}

/** Deterministic canonical JSON string for matching a deferred request to a single-use approval. */
export function stableArgsJson(args: unknown): string {
  return JSON.stringify(normalizeForJson(args)) ?? 'null'
}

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
const execution = new AsyncLocalStorage<{ name: string; approved: boolean }>()

/** Recheck authority after a yield without re-consuming a one-shot approval. */
export function assertExecutionPermission(settings: AgentSettings | undefined): void {
  const call = execution.getStore()
  if (!call) return
  const reason = toolRefusal(settings, call.name, 'working')
  if (reason) throw new Error(reason)
  if (!call.approved && needsApproval(settings, call.name)) throw new Error('approval_required')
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
      const run = (approved: boolean) =>
        execution.run({ name: tool.name, approved }, async () => {
          assertExecutionPermission(await deps.settings())
          return tool.execute(args, api, context)
        })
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
      if (!needsApproval(applied, tool.name)) return run(false)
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
        const now = Date.now()
        if (requiresEligibleRetry(tool.name)) {
          if (approvedCall(local, tool.name, argumentsJson, now, digest)) {
            mutationApprovals.set(api, () => {
              if (!consumeApprovedCall(local, tool.name, argumentsJson, Date.now(), digest))
                throw new Error('approval_unavailable')
            })
            return { kind: 'approved' as const }
          }
        } else if (consumeApprovedCall(local, tool.name, argumentsJson, now, digest)) {
          return { kind: 'approved' as const }
        }
        const row = createDeferredCall(
          local,
          {
            toolName: tool.name,
            toolDigest: digest,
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
        return run(true)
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
