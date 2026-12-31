import { afterEach, expect, it, vi } from 'vite-plus/test'
import { COMPACT_AFTER_TURN_7, compactedAgent, mockModel, say } from '../testing/conversation.ts'
import { toolCallResponse } from '../testing/model.ts'
import type { ToolCall } from '../testing/model.ts'
import { newAgentId } from '../testing/management.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

it('finds the words of messages that only a summary still covers', async () => {
  const agentId = await newAgentId()
  let pending: ToolCall | undefined
  const bodies = mockModel({
    usage: COMPACT_AFTER_TURN_7,
    answer: () => {
      const call = pending
      pending = undefined
      return call === undefined ? undefined : toolCallResponse(call)
    },
  })
  await compactedAgent(agentId, 'サクラ号')
  expect(bodies.at(-1)).toContain('Summary: the user set a codename')
  expect(bodies.at(-1)).not.toContain('サクラ号')

  pending = { name: 'history_search', arguments: { query: 'サクラ号 とは 不明語' } }
  await say(agentId, 'recall', 'What was it called?')
  expect(bodies.at(-1)).toContain('user: The codename is サクラ号.')

  pending = { name: 'history_search', arguments: { query: 'nonexistentword' } }
  await say(agentId, 'nothing', 'And this?')
  expect(bodies.at(-1)).toContain('No matching earlier messages.')
})
