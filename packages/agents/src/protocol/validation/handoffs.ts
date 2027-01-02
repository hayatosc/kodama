import * as v from 'valibot'
import type {
  HandoffConfirmRequest,
  HandoffDismissRequest,
  HandoffProposalInput,
  HandoffRetryRequest,
  HandoffRewrite,
  HandoffUpdateRequest,
} from '../handoffs.ts'
import { WorkspaceIdSchema } from './common.ts'
import {
  WorkspaceInstructionsSchema,
  WorkspaceMemberIdsSchema,
  WorkspaceNameSchema,
} from './workspaces.ts'

export const HandoffRewriteSchema = v.strictObject({
  handoffKey: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  selectedWorkspaceId: v.optional(v.pipe(v.string(), v.uuid())),
}) satisfies v.GenericSchema<unknown, HandoffRewrite>

const HandoffNewWorkspaceInputSchema = v.strictObject({
  name: WorkspaceNameSchema,
  instructions: v.optional(WorkspaceInstructionsSchema),
  memberIds: v.optional(WorkspaceMemberIdsSchema),
})

const HandoffCandidateIdsSchema = v.pipe(
  v.array(WorkspaceIdSchema),
  v.maxLength(5, 'workspaceIds must contain at most 5 candidates'),
)

const HandoffSummarySchema = v.optional(v.pipe(v.string(), v.trim(), v.maxLength(1000)))

const HandoffProposalFields = {
  action: v.picklist(['open', 'send']),
  requestText: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  summary: HandoffSummarySchema,
  workspaceIds: v.optional(HandoffCandidateIdsSchema),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  newWorkspace: v.optional(HandoffNewWorkspaceInputSchema),
}

export const HandoffProposalInputSchema = v.strictObject(
  HandoffProposalFields,
) satisfies v.GenericSchema<unknown, HandoffProposalInput>

export const HandoffUpdateRequestSchema = v.strictObject({
  expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  action: v.optional(v.picklist(['open', 'send'])),
  requestText: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000))),
  summary: HandoffSummarySchema,
  workspaceIds: v.optional(HandoffCandidateIdsSchema),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  newWorkspace: v.optional(HandoffNewWorkspaceInputSchema),
}) satisfies v.GenericSchema<unknown, HandoffUpdateRequest>

export const HandoffConfirmRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  explicitInput: v.optional(v.boolean()),
}) satisfies v.GenericSchema<unknown, HandoffConfirmRequest>

export const HandoffDismissRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
}) satisfies v.GenericSchema<unknown, HandoffDismissRequest>

export const HandoffRetryRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
}) satisfies v.GenericSchema<unknown, HandoffRetryRequest>

export const HandoffKeySchema = v.pipe(v.string(), v.minLength(1), v.maxLength(500))
