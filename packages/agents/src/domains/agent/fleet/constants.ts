import * as v from 'valibot'
import { FLEET_MUTATION_TOOL_NAMES, FLEET_TOOL_NAMES } from '../../../protocol/tool-policy.ts'
import { DisplayNameSchema } from '../../../protocol/validation/agents.ts'
import { ChoicesSchema } from '../approvals/choices.ts'
import { ScheduleSchema } from '../scheduling/schedule-spec.ts'

export const FLEET_TOOL_SET = new Set<string>(FLEET_TOOL_NAMES)
export const FLEET_MUTATION_SET = new Set<string>(FLEET_MUTATION_TOOL_NAMES)

export const DEFAULT_RECENT_LIMIT = 30
export const MAX_RECENT_LIMIT = 50
export const TRANSCRIPT_CHAR_BUDGET = 16_000

export const UpdateConfigToolSchema = v.strictObject({
  choices: v.optional(ChoicesSchema),
  displayName: v.optional(DisplayNameSchema),
  target: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  expectedVersion: v.pipe(v.number(), v.integer(), v.minValue(1)),
  reason: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  systemPrompt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64_000))),
  description: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
  labels: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,32}$/))), v.maxLength(16)),
  ),
  tools: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))), v.maxLength(64)),
  ),
  toolPolicy: v.optional(
    v.record(
      v.pipe(v.string(), v.regex(/^[a-z0-9_]{1,64}$/)),
      v.picklist(['allow', 'ask', 'auto', 'deny']),
    ),
  ),
})

export const WriteSkillToolSchema = v.strictObject({
  target: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  name: v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,64}$/)),
  description: v.pipe(v.string(), v.minLength(1), v.maxLength(1_024)),
  body: v.pipe(v.string(), v.minLength(1), v.maxLength(50_000)),
  evidence: v.pipe(v.string(), v.minLength(1), v.maxLength(2_000)),
  expectedRevision: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
})

export const ManageScheduleToolSchema = v.strictObject({
  target: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  operation: v.picklist(['create', 'pause', 'resume', 'edit', 'cancel']),
  reason: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  taskId: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  schedule: v.optional(ScheduleSchema),
  instruction: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(16_000))),
  sessionMode: v.optional(v.picklist(['new', 'resume'])),
})
