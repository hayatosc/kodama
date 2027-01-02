import * as v from 'valibot'
import { WORK_CONTEXT_MAX_LENGTH, WORK_INPUT_LIMIT, WORK_SCHEDULE_MAX_EXECUTIONS } from '../work.ts'
import type {
  WorkAnswerRequest,
  WorkApprovalDecisionRequest,
  WorkControlRequest,
  WorkFollowUpRequest,
  WorkStartRequest,
} from '../work.ts'
import { AgentIdSchema, RequestIdSchema, WorkspaceIdSchema } from './common.ts'

/** One-off and recurring work share the request form, so they accept the same attachments. */
export const WorkInputIdsSchema = v.pipe(
  v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  v.maxLength(WORK_INPUT_LIMIT),
)

export const WorkStartSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  workspaceId: WorkspaceIdSchema,
  sourceMessageId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  assigneeAgentId: AgentIdSchema,
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  context: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(WORK_CONTEXT_MAX_LENGTH))),
  inputIds: v.optional(WorkInputIdsSchema),
  allowedTools: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
      v.maxLength(32),
      v.check((tools) => new Set(tools).size === tools.length),
    ),
  ),
}) satisfies v.GenericSchema<unknown, WorkStartRequest>

export const WorkFollowUpSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(16_000)),
  mode: v.picklist(['followUp', 'steer']),
}) satisfies v.GenericSchema<unknown, WorkFollowUpRequest>

export const WorkControlSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
}) satisfies v.GenericSchema<unknown, WorkControlRequest>

export const WorkApprovalDecisionSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  decision: v.picklist(['approve', 'deny']),
  note: v.optional(v.pipe(v.string(), v.maxLength(1000))),
}) satisfies v.GenericSchema<unknown, WorkApprovalDecisionRequest>

export const WorkAnswerSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  selected: v.optional(v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(20)))),
}) satisfies v.GenericSchema<unknown, WorkAnswerRequest>

export const WorkScheduleCreateSchema = v.strictObject({
  requestId: RequestIdSchema,
  workspaceId: WorkspaceIdSchema,
  sourceMessageId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  assigneeAgentId: AgentIdSchema,
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  context: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(WORK_CONTEXT_MAX_LENGTH))),
  inputIds: v.optional(WorkInputIdsSchema),
  allowedTools: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))), v.maxLength(20)),
  ),
  everySeconds: v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(31_536_000)),
  startAt: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  maxExecutions: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(WORK_SCHEDULE_MAX_EXECUTIONS)),
  ),
})

export const WorkScheduleControlSchema = v.strictObject({
  requestId: RequestIdSchema,
  action: v.picklist(['pause', 'resume', 'cancel']),
})
