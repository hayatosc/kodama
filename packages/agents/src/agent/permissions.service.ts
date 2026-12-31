import { AsyncLocalStorage } from 'node:async_hooks'
import type { AgentSettings, CreateAgentOverrides } from '../protocol.ts'
import { isFleetMutationTool } from '../tools/fleet.ts'
import { defaultToolPolicy, highRiskTools } from './runtime/tool-permissions.ts'
import { toolRefusal } from './runtime/restrictions.ts'
import type { Context } from '@earendil-works/chord/context'
import { activateGrant, hasGrant, offerApproval } from './local-db/approval-grants.repository.ts'
import { operatorInput } from './runtime/inputs.ts'
import type { currentRunProvenance } from './runtime/inputs.ts'
import {
  approvalNotice,
  isPeerApproval,
  peerApprovalPrefix,
  steeredApprovals,
  type MutationResume,
} from './approval-resume.ts'
import type { RecordChat } from './local-db/chat.repository.ts'
import type {
  EntryId,
  EntryRecord,
  SubmissionId,
  ToolExecutionApi,
  ToolRegistration,
} from '@earendil-works/pi-durable'
import { choicePrompt, readSelection } from './choices.ts'
import { stableArgsJson } from '../lib/stable-args-json.ts'
import { sha256Hex } from '../lib/hash.ts'
import {
  approvedCall,
  consumeApprovalById,
  contactTargetId,
  getDeferredCall,
  createDeferredCall,
  wasDenied,
} from './local-db/deferred.repository.ts'
import type { LocalDb } from './local-db/local.ts'
import { contactReplay, contactView } from './local-db/contacts.repository.ts'
import { cancellationReplay } from './local-db/scheduled-tasks.repository.ts'
import { scheduledCreationReplay } from './scheduling/scheduling.service.ts'
import { outboxReplay } from './outbox.service.ts'
import { recordNotification } from './notifications.service.ts'
import type { RequestableAction } from './fleet.service.ts'
import {
  asksDirectly,
  asksForNewAgent,
  asksToDiscard,
  describesManner,
  readOutsideText,
} from './direct-request.ts'
import { quotedAdditions } from './quoted-request.ts'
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
  toolsUsedSince?: (entry: EntryId, context: Context) => Promise<string[] | undefined>
  recordChat?: RecordChat
  archivedEntry?: MutationResume['archivedEntry']
  configVersion?: () => number
  /** The operator already approved every call of this run. */
  runApproved?: () => boolean
  toolDigest?: string
  beforeTool?: (toolName: string, args?: unknown) => Promise<void>
  beforeConsume?: (toolName: string, args?: unknown) => Promise<void>
  automaticMcpWrite?: (args: unknown) => Promise<boolean>
  reusableMcpApproval?: boolean
  precheck?: (
    toolName: string,
    args: unknown,
    api: ToolExecutionApi,
  ) => Promise<
    | {
        detail: string
        operatorDetail?: string
        binding: string
        committed?: boolean
        elevation?: boolean
        requestable?: RequestableAction
        targetId?: string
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

// These tools check who asked. After an approval they need the original owner
// message, because the resumed run only contains the approval event.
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

function operatorWrote(
  change: RequestableAction,
  asked: readonly string[],
  readOutside: (allowed?: string) => Promise<boolean>,
): boolean | Promise<boolean> {
  if ('stated' in change)
    return change.stated.every((value) => asked.some((text) => text.includes(value)))
  const [message, ...others] = asked
  if (message === undefined || others.length > 0) return false
  if ('discards' in change)
    return asksToDiscard(message) ? readOutside('list_artifacts').then((read) => !read) : false
  if ('creates' in change)
    return asksForNewAgent(message, change.reserves) ? readOutside().then((read) => !read) : false
  if ('named' in change)
    return asksDirectly(message, change) ? readOutside().then((read) => !read) : false
  const quoted = 'addedTo' in change && quotedAdditions(message)?.get(change.addedTo)
  if (quoted) return change.lines.every((line) => quoted.includes(line))
  return change.manner && describesManner(change.lines) && asksDirectly(message, change.manner)
    ? readOutside().then((read) => !read)
    : false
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
  requestable: boolean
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
  const policy = settings?.toolPolicy?.[name] ?? defaultToolPolicy(name)
  if (
    needsApproval(settings, name, call?.name === name && call.automaticMcpWrite) &&
    !(call?.name === name && (call.approved || (call.requestable && policy !== 'ask')))
  )
    throw new Error('approval_required')
}

function peerAccess(entries: readonly EntryRecord[], tool: string): 'normal' | 'proposal' {
  const resume = entries.some(isPeerApproval)
  const peer = entries.some(
    ({ kind, data }) =>
      kind === 'kodama.agent-message' ||
      (kind === 'kodama.event-message' &&
        typeof data === 'object' &&
        data !== null &&
        'source' in data &&
        data.source === 'peer'),
  )
  if (
    tool === 'current_time' ||
    tool === 'discover_agents' ||
    (!resume && (!peer || tool === 'contact_agent'))
  )
    return 'normal'
  const first = entries[0]
  const direct =
    first?.kind === 'kodama.agent-message' &&
    typeof first.data === 'object' &&
    first.data !== null &&
    'hop' in first.data &&
    first.data.hop === 1
  if (
    entries.length === 1 &&
    (direct || resume) &&
    ['inspect_agent', 'update_agent_config', 'write_agent_skill'].includes(tool)
  )
    return 'proposal'
  throw new Error(scheduleMutation(tool) ? 'schedule_owner_required' : 'peer_tool_restricted')
}

const peerReviewPrefix = `${peerApprovalPrefix}review:`
const reviewLink = ':recheck:'

function peerDigest(
  tool: string,
  check: { binding: string; targetId?: string },
  resumed: ReturnType<typeof getDeferredCall>,
  local: LocalDb | undefined,
  now: number,
) {
  const base = `${peerApprovalPrefix}${check.binding}`
  if (tool === 'inspect_agent') {
    if (resumed?.toolName === tool && resumed.toolDigest === base) return base
    return `${peerReviewPrefix}${check.binding}`
  }
  if (!resumed || !local || !check.targetId) return base
  if (resumed.toolName === tool && resumed.toolDigest?.startsWith(`${base}${reviewLink}`))
    return resumed.toolDigest
  if (resumed.state !== 'consumed' || resumed.expiresAt <= now) return base
  const id =
    resumed.toolName === 'inspect_agent'
      ? resumed.approvalId
      : resumed.toolDigest?.split(reviewLink)[1]
  const review = id && getDeferredCall(local, id, now)
  return review &&
    review.toolName === 'inspect_agent' &&
    review.toolDigest === `${peerReviewPrefix}${check.targetId}`
    ? `${base}${reviewLink}${review.approvalId}`
    : base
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
      let requestable = false
      const run = (approved: boolean, overrides?: CreateAgentOverrides, consume?: () => void) =>
        execution.run(
          {
            name: tool.name,
            approved,
            automaticMcpWrite,
            requestable,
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
      const peerFleet = peerAccess(provenance?.entries ?? [], tool.name) === 'proposal'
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
      if (peerFleet && notice && (!resumed || resumed.state === 'expired'))
        throw new Error('approval_unavailable')
      if (policy !== 'ask' && deps.automaticMcpWrite)
        automaticMcpWrite = await deps.automaticMcpWrite(args)
      signal?.throwIfAborted()
      const prompt = choicePrompt(tool.name, args, '')
      const argumentsJson = stableArgsJson(args)
      const runApproved =
        deps.runApproved?.() === true && !wasDenied(await deps.local(), tool.name, argumentsJson)
      const automatic =
        !peerFleet &&
        !prompt &&
        (resumed?.toolName !== tool.name ||
          (runApproved && resumed.argumentsJson !== argumentsJson)) &&
        (runApproved || !needsApproval(applied, tool.name, automaticMcpWrite))
      const fleetMutation = isFleetMutationTool(tool.name)
      const mandatoryApproval = tool.name === 'create_agent' || fleetMutation
      const ownerChecked = OWNER_CHECKED_TOOLS.has(tool.name)
      const resumeOwner = (approvalId: string, entries: string | null | undefined) => {
        const decision = notice ?? steered?.notices.find((item) => item.approvalId === approvalId)
        if (decision && entries)
          mutationResumes.set(api, {
            entryId: decision.entryId,
            inputEntries: entries,
            archivedEntry: deps.archivedEntry,
          })
      }
      if (automatic && !mandatoryApproval) {
        if (ownerChecked && resumed) resumeOwner(resumed.approvalId, resumed.inputEntries)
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
        return run(runApproved)
      }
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
      const slug =
        typeof args === 'object' && args !== null && 'slug' in args && typeof args.slug === 'string'
          ? args.slug
          : undefined
      if (tool.name === 'task_write' && slug !== undefined) {
        const receipt = await deps.taskWriteReceipt?.(slug, String(api.taskId))
        if (receipt !== undefined) return { output: [{ type: 'text', text: receipt }] }
      }
      const approvedContact =
        tool.name === 'contact_agent'
          ? decisions.find(
              (row) =>
                row?.toolName === tool.name &&
                row.state === 'approved' &&
                row.argumentsJson === argumentsJson,
            )
          : undefined
      const boundTarget = approvedContact && contactTargetId(approvedContact)
      const check = await deps.precheck?.(
        tool.name,
        boundTarget ? { target: boundTarget } : args,
        api,
      )
      signal?.throwIfAborted()
      if (check?.committed === true) return run(true)
      if (automatic && !check?.elevation) return run(false)
      const base =
        policy === 'ask'
          ? '実行前に毎回確認する設定です。'
          : '影響の大きい操作のため、確認が必要です。'
      if (peerFleet && !check?.binding) throw new Error('peer_tool_restricted')
      const reason =
        check && peerFleet
          ? `エージェントからの依頼：${check.detail}${tool.name === 'inspect_agent' && policy === 'allow' ? '（同じ依頼での再確認を含む）' : ''}`
          : check?.detail || base
      const digest =
        peerFleet && check
          ? peerDigest(tool.name, check, resumed, localDb, deps.now?.() ?? Date.now())
          : [deps.toolDigest, check?.binding].filter((part) => part !== undefined).join(':') || null
      const sourceTask = `${String(api.taskId)}:${await sha256Hex(`${digest ?? ''}:${argumentsJson}`)}`
      const owner =
        !notice && !steered && provenance?.entries.length && provenance.entries.every(operatorInput)
      const asked = provenance?.entries.map((entry) => operatorInput(entry)?.content ?? '') ?? []
      if (
        check?.requestable &&
        owner &&
        !peerFleet &&
        policy !== 'ask' &&
        (await operatorWrote(check.requestable, asked, async (allowed) => {
          const [entry] = provenance?.entries ?? []
          const attached = typeof entry?.model?.[0]?.content !== 'string'
          const used = entry && (await deps.toolsUsedSince?.(entry.id, context))
          return (
            attached ||
            used === undefined ||
            readOutsideText(used.filter((name) => name !== allowed))
          )
        }))
      ) {
        approvedBindings.set(api, check.binding)
        requestable = true
        return run(false)
      }
      const continuation = resumed?.state === 'consumed' ? resumed.approvalId : undefined
      const reusable = deps.toolDigest
        ? policy !== 'ask' && deps.reusableMcpApproval === true
        : LOW_RISK_TOOLS.has(tool.name)
      const target =
        !prompt && !peerFleet && (owner || continuation) && reusable && !scoped
          ? tool.name
          : undefined
      const grantKey =
        target && (await sha256Hex(JSON.stringify([tool.name, digest, target, policy])))
      const version = deps.configVersion?.()
      const outcome = await deps.serialize(async () => {
        const local = await deps.local()
        const mayRecheck =
          peerFleet &&
          tool.name === 'inspect_agent' &&
          policy === 'allow' &&
          ((await deps.settings())?.toolPolicy?.[tool.name] ?? defaultToolPolicy(tool.name)) ===
            'allow'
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
        if (
          mayRecheck &&
          match?.state === 'consumed' &&
          (match.toolName === 'update_agent_config' || match.toolName === 'write_agent_skill') &&
          match.decisionVersion === version &&
          version === deps.configVersion?.() &&
          match.expiresAt > now &&
          !notice?.ids
        ) {
          const reviewId = match.toolDigest?.split(reviewLink)[1]
          const review = reviewId && getDeferredCall(local, reviewId, now)
          if (
            review &&
            review.toolName === 'inspect_agent' &&
            review.toolDigest === digest &&
            review.state === 'consumed' &&
            review.decisionVersion === version &&
            review.expiresAt > now
          )
            return { kind: 'recheck' as const }
        }
        if (settled && !exact(match)) return { kind: 'settled' as const, state: settled }
        if (
          (prompt || peerFleet) &&
          match &&
          sameCall(match) &&
          (match.state === 'denied' || match.state === 'consumed')
        )
          return { kind: 'settled' as const, state: match.state }
        // A follow-up schedule change needs its own approval, but its provenance is
        // the original request, not the system event that resumed the first change.
        const scheduleFollowUp =
          match?.state === 'consumed' &&
          scheduleMutation(match.toolName) &&
          scheduleMutation(tool.name)
        const inputEntries =
          scoped && notice && match && (match.toolName === tool.name || scheduleFollowUp)
            ? match.inputEntries
            : ownerChecked && notice && resumed?.inputEntries
              ? resumed.inputEntries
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
          else if (ownerChecked) resumeOwner(match.approvalId, match.inputEntries)
          const consumeOnMutation = scoped || !!deps.toolDigest || tool.name === 'execute_code'
          if (consumeOnMutation) mutationApprovals.set(api, consume)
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
          if (ownerChecked && resumed) resumeOwner(resumed.approvalId, resumed.inputEntries)
          return { kind: 'approved' as const, overrides: undefined }
        }
        const row = createDeferredCall(
          local,
          {
            toolName: tool.name,
            toolDigest: digest,
            ...(inputEntries ? { inputEntries } : {}),
            argumentsJson,
            reason: `${reason}${check?.operatorDetail ?? ''}`,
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
      if (outcome.kind === 'recheck') {
        if (check) approvedBindings.set(api, check.binding)
        return run(false)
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
