import * as v from 'valibot'
import { MESSAGE_CONTENT_MAX_LENGTH } from '../chat.ts'
import { AttachmentIds } from '../attachments.ts'
import { AvatarChoiceSchema } from '../avatar.ts'
import type { SendMessageRequest } from '../chat.ts'
import type { IngestEventRequest, ResolveDeferredCallRequest } from '../inbox.ts'
import { UUID_PATTERN } from '../../shared/uuid.ts'
import { contentMessage, parseInput, RequestIdSchema } from './common.ts'
import { HandoffRewriteSchema } from './handoffs.ts'

export const HistoryQuerySchema = v.strictObject({
  before: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

const SendMessageRequestSchema = v.object(
  {
    requestId: RequestIdSchema,
    expectedVersion: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    sessionMode: v.optional(v.picklist(['resume', 'new'])),
    content: v.pipe(
      v.string(contentMessage),
      v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
    ),
    attachmentIds: v.optional(AttachmentIds),
    handoffRewrite: v.optional(HandoffRewriteSchema),
    whenBusy: v.optional(
      v.picklist(
        ['followUp', 'steer', 'interrupt'],
        'whenBusy must be followUp, steer, or interrupt',
      ),
    ),
  },
  'Expected a message with requestId and content',
) satisfies v.GenericSchema<unknown, SendMessageRequest>

const IngestEventSchema = v.strictObject({
  requestId: RequestIdSchema,
  source: v.picklist(['user', 'webhook', 'schedule', 'peer', 'mcp', 'approval']),
  content: v.pipe(
    v.string(contentMessage),
    v.check((content) => content.trim().length > 0, contentMessage),
    v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
  ),
  sessionMode: v.optional(v.picklist(['resume', 'new'])),
  whenBusy: v.optional(v.picklist(['followUp', 'steer', 'interrupt'])),
  metadata: v.optional(
    v.record(
      v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
      v.pipe(v.string(), v.maxLength(1_024)),
    ),
  ),
}) satisfies v.GenericSchema<unknown, IngestEventRequest>

const ResolveDeferredCallSchema = v.strictObject({
  selected: v.optional(
    v.pipe(
      v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(7))),
      v.minLength(1),
      v.maxLength(8),
    ),
  ),
  approvalId: v.pipe(v.string(), v.regex(UUID_PATTERN, 'approvalId must be a lowercase UUID v7')),
  decision: v.picklist(['approve', 'deny']),
  scope: v.optional(v.picklist(['once', 'session', 'always'])),
  agentPermissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  agentAvatar: v.optional(AvatarChoiceSchema),
  note: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
}) satisfies v.GenericSchema<unknown, ResolveDeferredCallRequest>

export function parseMessage(value: unknown): SendMessageRequest {
  const message = parseInput(SendMessageRequestSchema, value)
  if (!message.content.trim() && !message.attachmentIds) throw new TypeError(contentMessage)
  return message
}

export function parseIngestEvent(value: unknown): IngestEventRequest {
  return parseInput(IngestEventSchema, value)
}

export function parseResolveDeferredCall(value: unknown): ResolveDeferredCallRequest {
  return parseInput(ResolveDeferredCallSchema, value)
}
