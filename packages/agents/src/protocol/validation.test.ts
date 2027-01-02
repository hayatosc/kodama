import { describe, expect, it } from 'vite-plus/test'
import { parseAgentId, SlugSchema } from './validation/agents.ts'
import { ArtifactUploadSchema } from './validation/artifacts.ts'
import { parseMessage } from './validation/chat.ts'
import { parseInput, parseRequestId } from './validation/common.ts'
import { ExtensionPageSchema } from './validation/extensions.ts'
import { HandoffRewriteSchema } from './validation/handoffs.ts'
import { WorkspaceMemoryMutationSchema } from './validation/memory.ts'
import { NotificationQuerySchema, NotificationReadSchema } from './validation/notifications.ts'
import { TimezoneSchema } from './validation/presets.ts'
import { UsageQuerySchema } from './validation/usage.ts'
import { WorkAnswerSchema, WorkScheduleCreateSchema, WorkStartSchema } from './validation/work.ts'
import { MAX_ARTIFACT_BYTES } from './artifacts.ts'

describe('extension boundaries', () => {
  it('accepts arbitrary binary files, including empty files, without an extension allowlist', () => {
    for (const bytes of [new Uint8Array(), new Uint8Array([0, 255, 128, 1])]) {
      const upload = { filename: 'file.custom', mediaType: 'application/octet-stream', bytes }
      expect(parseInput(ArtifactUploadSchema, upload)).toEqual(upload)
    }
  })

  it('rejects oversized bytes, unsafe names, header controls, and caller-supplied ownership', () => {
    const upload = { filename: 'file.zip', mediaType: 'application/zip', bytes: new Uint8Array() }
    for (const filename of ['', '../file', 'a\\\\b', 'a\r\nb', 'a\u0000b'])
      expect(() => parseInput(ArtifactUploadSchema, { ...upload, filename })).toThrow(TypeError)
    expect(() =>
      parseInput(ArtifactUploadSchema, { ...upload, mediaType: 'text/html\r\nx:y' }),
    ).toThrow(TypeError)
    expect(() => parseInput(ArtifactUploadSchema, { ...upload, owner: 'another-agent' })).toThrow(
      TypeError,
    )
    expect(() => parseInput(ArtifactUploadSchema, { ...upload, bytes: [1, 2] })).toThrow(TypeError)
    expect(() =>
      parseInput(ArtifactUploadSchema, {
        ...upload,
        bytes: new Uint8Array(MAX_ARTIFACT_BYTES + 1),
      }),
    ).toThrow('Artifact exceeds byte limit')
  })

  it('bounds list reads and accepts only exact safe notification sequences', () => {
    expect(parseInput(ExtensionPageSchema, {})).toEqual({ limit: 50 })
    expect(parseInput(NotificationQuerySchema, {})).toEqual({ limit: 50, unreadOnly: false })
    for (const limit of [0, 101, 1.5, Infinity])
      expect(() => parseInput(NotificationQuerySchema, { limit })).toThrow(TypeError)
    for (const seq of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => parseInput(NotificationReadSchema, { seq })).toThrow(TypeError)
    expect(parseInput(NotificationReadSchema, { seq: 1 })).toEqual({ seq: 1 })
  })
})

const v7 = '019a19ac-0000-7000-8000-00000000000a'
const v4 = '550e8400-e29b-41d4-a716-446655440000'

describe('public agent IDs', () => {
  it('accepts a lowercase canonical v7 ID', () => {
    expect(parseAgentId(v7)).toBe(v7)
  })

  it('rejects v4 and uppercase v7 IDs', () => {
    for (const id of [v4, v7.toUpperCase()]) {
      expect(() => parseAgentId(id)).toThrow('agentId must be a lowercase UUID v7')
    }
  })

  it('keeps UUIDs out of slugs, including rejected v4 IDs', () => {
    for (const id of [v4, v7]) {
      expect(() => parseInput(SlugSchema, id)).toThrow('slug cannot be a UUID')
    }
    expect(parseInput(SlugSchema, 'assistant')).toBe('assistant')
  })
})

describe('messages', () => {
  it('accepts request IDs of 1–128 letters, digits, underscores, or hyphens', () => {
    for (const id of ['a', 'A-z_09', 'r'.repeat(128)]) expect(parseRequestId(id)).toBe(id)
    for (const id of ['', 'r'.repeat(129), 'has space', 'dot.ted', 'slash/ed', 'é']) {
      expect(() => parseRequestId(id)).toThrow('requestId')
    }
  })

  it('accepts content of up to 16,000 characters', () => {
    const content = 'x'.repeat(16_000)
    expect(parseMessage({ requestId: 'max', content })).toEqual({ requestId: 'max', content })
    expect(() => parseMessage({ requestId: 'over', content: `${content}x` })).toThrow('content')
  })
})

describe('work requests', () => {
  it('accepts the same number of attachments for one-off and recurring work', () => {
    const request = {
      requestId: 'attachments',
      workspaceId: '019abf00-0000-7000-8000-000000000010',
      sourceMessageId: 'message',
      assigneeAgentId: '019abf00-0000-7000-8000-000000000011',
      title: '確認',
    }
    const inputIds = Array.from({ length: 50 }, (_, index) => `file-${index}`)
    const one = { ...request, context: '' }
    const recurring = { ...request, everySeconds: 3600 }
    expect(parseInput(WorkStartSchema, { ...one, inputIds }).inputIds).toHaveLength(50)
    expect(parseInput(WorkScheduleCreateSchema, { ...recurring, inputIds }).inputIds).toHaveLength(
      50,
    )
    const over = [...inputIds, 'file-50']
    expect(() => parseInput(WorkStartSchema, { ...one, inputIds: over })).toThrow(TypeError)
    expect(() => parseInput(WorkScheduleCreateSchema, { ...recurring, inputIds: over })).toThrow(
      TypeError,
    )
  })
})

describe('validation boundary fixes', () => {
  it('uses workspace v7 IDs for handoff rewrite selections', () => {
    const request = { handoffKey: 'handoff', expectedRevision: 1 }
    expect(parseInput(HandoffRewriteSchema, { ...request, selectedWorkspaceId: v7 })).toEqual({
      ...request,
      selectedWorkspaceId: v7,
    })
    for (const id of [v4, v7.toUpperCase()]) {
      expect(() =>
        parseInput(HandoffRewriteSchema, { ...request, selectedWorkspaceId: id }),
      ).toThrow(TypeError)
    }
  })

  it('accepts same-day usage queries and rejects ranges over 366 inclusive days', () => {
    const query = { from: '2028-01-01', to: '2028-01-01', groupBy: 'day' as const }
    expect(parseInput(UsageQuerySchema, query)).toMatchObject(query)
    expect(
      parseInput(UsageQuerySchema, { ...query, from: '2028-01-01', to: '2028-12-31' }),
    ).toMatchObject({ from: '2028-01-01', to: '2028-12-31' })
    expect(() =>
      parseInput(UsageQuerySchema, { ...query, from: '2028-01-01', to: '2029-01-01' }),
    ).toThrow(TypeError)
  })

  it('rejects blank memory corrections at the boundary', () => {
    const mutation = {
      requestId: 'correct-1',
      action: 'correct' as const,
      memoryId: 'memory-1',
      revision: 1,
    }
    expect(parseInput(WorkspaceMemoryMutationSchema, { ...mutation, content: 'updated' })).toEqual({
      ...mutation,
      content: 'updated',
    })
    expect(() =>
      parseInput(WorkspaceMemoryMutationSchema, { ...mutation, content: '   ' }),
    ).toThrow(TypeError)
  })

  it('bounds and deduplicates work answer selections', () => {
    const answer = { requestId: 'answer-1', approvalId: 'approval-1' }
    expect(parseInput(WorkAnswerSchema, { ...answer, selected: [0, 20] })).toEqual({
      ...answer,
      selected: [0, 20],
    })
    expect(() => parseInput(WorkAnswerSchema, { ...answer, selected: [1, 1] })).toThrow(TypeError)
    expect(() =>
      parseInput(WorkAnswerSchema, {
        ...answer,
        selected: Array.from({ length: 22 }, (_, i) => i),
      }),
    ).toThrow(TypeError)
  })

  it('rejects unknown preset time zones', () => {
    expect(parseInput(TimezoneSchema, 'Asia/Tokyo')).toBe('Asia/Tokyo')
    for (const zone of ['Not/AZone', '   ']) {
      expect(() => parseInput(TimezoneSchema, zone)).toThrow(TypeError)
    }
  })
})
