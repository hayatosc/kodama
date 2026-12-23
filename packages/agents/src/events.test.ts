import { describe, expect, it } from 'vite-plus/test'
import {
  decodeAgentEvent,
  encodeAgentEvent,
  isAgentEvent,
  isAgentSendEvent,
  outputArtifacts,
} from './events.ts'
import type { AgentEvent } from './protocol.ts'

function agentEvent(value: unknown): AgentEvent {
  if (!isAgentEvent(value)) throw new Error('fixture breaks the event contract')
  return value
}

const snapshot = agentEvent({
  type: 'snapshot',
  entries: [{ id: 1, conversationId: 1, kind: 'user', data: { text: 'hi' } }],
  tools: [],
  nestedTools: [],
  compactions: [],
  inbox: [{ id: 2, mode: 'followUp', content: 'next' }],
  agent: {},
  usage: { models: {}, tools: {} },
})

const update = agentEvent({
  type: 'message_update',
  usage: {},
  changes: [
    { type: 'text_start', contentIndex: 0, block: { type: 'text', text: '' } },
    { type: 'text_delta', contentIndex: 0, delta: 'Hel' },
    { type: 'toolcall_start', contentIndex: 1, block: { type: 'toolCall', id: 'c1' } },
  ],
})

function frameData(frame: string): string {
  const line = frame.split('\n').find((part) => part.startsWith('data: '))
  if (!line) throw new Error('no data line')
  return line.slice(6)
}

describe('agent event contract', () => {
  it('uses structured output metadata rather than arbitrary tool text and restores older text artifacts', () => {
    const file = {
      artifactId: crypto.randomUUID(),
      filename: 'file.pdf',
      mediaType: 'application/pdf',
      size: 24,
      createdAt: 1,
      expiresAt: 2,
    }
    const message = {
      role: 'toolResult',
      toolName: 'execute_code',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ files: [file] }) }],
    }
    expect(outputArtifacts(message)).toBeUndefined()
    const details = { artifacts: [file, { ...file, artifactId: crypto.randomUUID() }] }
    expect(outputArtifacts({ ...message, details })).toEqual(details.artifacts)
    expect(outputArtifacts({ ...message, details, isError: true })).toBeUndefined()
    expect(outputArtifacts({ ...message, details: { artifacts: [file, file] } })).toBeUndefined()
    expect(
      outputArtifacts({
        ...message,
        toolName: 'create_artifact',
        content: [{ type: 'text', text: JSON.stringify(file) }],
      }),
    ).toEqual([file])
  })

  it('round-trips encoded events and names each frame after its type', () => {
    for (const event of [snapshot, update, agentEvent({ type: 'run_end', inputs: [2] })]) {
      const frame = encodeAgentEvent(event)
      expect(frame.startsWith(`event: ${event.type}\n`)).toBe(true)
      expect(decodeAgentEvent(frameData(frame))).toEqual(event)
    }
  })

  it('keeps unknown extra fields', () => {
    expect(isAgentEvent({ type: 'turn_start', addedLater: true })).toBe(true)
  })

  it('round-trips a continue submission that has no user entry', () => {
    const event = {
      type: 'submission',
      record: {
        type: 'continue',
        id: 1,
        conversationId: 1,
        status: 'unanswered',
        reason: 'nothing_to_answer',
      },
    }
    expect(decodeAgentEvent(JSON.stringify(event))).toEqual(event)
    expect(isAgentSendEvent(event)).toBe(true)
  })

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid content index %s',
    (contentIndex) => {
      expect(
        isAgentEvent({
          type: 'message_update',
          usage: {},
          changes: [{ type: 'text_delta', contentIndex, delta: 'text' }],
        }),
      ).toBe(false)
    },
  )

  it('rejects unknown types, malformed JSON and events missing fields consumers read', () => {
    expect(decodeAgentEvent('{"type":"brand_new_event"}')).toBeUndefined()
    expect(decodeAgentEvent('{"type":')).toBeUndefined()
    expect(isAgentEvent({ ...snapshot, inbox: undefined })).toBe(false)
    expect(
      isAgentEvent({
        type: 'message_update',
        usage: {},
        changes: [{ type: 'text_delta', contentIndex: 0 }],
      }),
    ).toBe(false)
    expect(
      isAgentEvent({
        type: 'message_start',
        message: { role: 'assistant', content: [{ type: 'text' }] },
      }),
    ).toBe(false)
  })

  it('accepts the send stream receipt only on send streams', () => {
    const accepted = { type: 'accepted', requestId: 'r1', submissionId: 3 }
    expect(isAgentSendEvent(accepted)).toBe(true)
    expect(isAgentEvent(accepted)).toBe(false)
  })
})
