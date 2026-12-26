import { describe, expect, it } from 'vite-plus/test'
import {
  memberActive,
  repeatsPendingSend,
  resolveRoomRecipients,
  singleMemberReplacementNeeded,
} from './member-selection.ts'
import type { AgentSummary, WorkspaceMemberView } from '@kodama/agents/protocol'

const member = (status: WorkspaceMemberView['status']): WorkspaceMemberView => ({
  agentId: 'agent-1',
  displayName: 'Agent',
  status,
  participation: 'normal',
})

const agent = (status: AgentSummary['status']): AgentSummary => ({
  agentId: 'agent-1',
  kind: 'working',
  displayName: 'Agent',
  status,
  desiredVersion: 1,
  appliedVersion: 1,
  pending: false,
  createdAt: 1,
  updatedAt: 1,
})

describe('member selection registry freshness', () => {
  it('keeps a single member when the registry has reactivated it', () => {
    expect(singleMemberReplacementNeeded([member('paused')], [agent('active')])).toBe(false)
    expect(memberActive('agent-1', [agent('active')], [member('paused')])).toBe(true)
  })

  it('requires replacement when the registry reports the member paused', () => {
    expect(singleMemberReplacementNeeded([member('active')], [agent('paused')])).toBe(true)
    expect(memberActive('agent-1', [agent('paused')], [member('active')])).toBe(false)
  })

  it('prefers explicit mentions over an unavailable reply author', () => {
    const members = [member('paused'), { ...member('active'), agentId: 'agent-2' }]
    const agents = [agent('paused'), { ...agent('active'), agentId: 'agent-2' }]
    expect(resolveRoomRecipients(['agent-2'], 'agent-1', agents, members)).toEqual({
      kind: 'send',
      mentions: ['agent-2'],
    })
    expect(resolveRoomRecipients([], 'agent-1', agents, members)).toEqual({
      kind: 'unavailable',
      reason: 'reply',
    })
    expect(resolveRoomRecipients([], undefined, agents, members)).toEqual({
      kind: 'send',
      mentions: ['agent-2'],
    })
    expect(
      resolveRoomRecipients(
        [],
        undefined,
        [agent('active'), { ...agent('active'), agentId: 'agent-2' }],
        [member('active'), { ...member('active'), agentId: 'agent-2' }],
      ),
    ).toEqual({ kind: 'picker' })
    expect(resolveRoomRecipients([], undefined, [agent('paused')], [member('paused')])).toEqual({
      kind: 'unavailable',
      reason: 'none',
    })
  })
})

describe('recipient choice after the chosen member is lost', () => {
  const members = [member('active'), { ...member('active'), agentId: 'agent-2' }]
  const agents = [agent('active'), { ...agent('paused'), agentId: 'agent-2' }]

  it('asks again instead of falling back to the sole member or the reply author', () => {
    expect(resolveRoomRecipients([], undefined, agents, members, true)).toEqual({ kind: 'picker' })
    expect(resolveRoomRecipients([], 'agent-1', agents, members, true)).toEqual({ kind: 'picker' })
  })

  it('sends to a new choice and reports when nobody is left', () => {
    expect(resolveRoomRecipients(['agent-1'], undefined, agents, members, true)).toEqual({
      kind: 'send',
      mentions: ['agent-1'],
    })
    expect(
      resolveRoomRecipients([], undefined, [agent('paused')], [member('paused')], true),
    ).toEqual({ kind: 'unavailable', reason: 'none' })
  })
})

describe('repeating a send with an unknown outcome', () => {
  const pending = {
    requestId: 'request-1',
    content: 'Hello',
    mentions: ['agent-1'],
    selection: [],
  }
  const attempt = {
    content: 'Hello',
    selection: [],
    picked: undefined,
    replyToMessageId: undefined,
  }

  it('repeats an inferred recipient whatever the members are now', () => {
    expect(repeatsPendingSend(pending, attempt)).toBe(true)
    expect(repeatsPendingSend({ ...pending, selection: ['agent-1'] }, attempt)).toBe(false)
  })

  it('starts a new request when the message or the chosen recipient differs', () => {
    expect(repeatsPendingSend(pending, { ...attempt, content: 'Bye' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, replyToMessageId: 'm1' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, selection: ['agent-2'] })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, picked: 'agent-2' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, picked: 'agent-1' })).toBe(true)
  })
})
