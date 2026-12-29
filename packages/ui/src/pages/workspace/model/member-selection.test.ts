import { describe, expect, it } from 'vite-plus/test'
import {
  memberActive,
  recipientProblem,
  repeatsPendingSend,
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

  it('uses the room member status when the registry has not seen the agent yet', () => {
    expect(memberActive('agent-1', [], [member('active')])).toBe(true)
    expect(memberActive('agent-1', [], [member('paused')])).toBe(false)
  })
})

describe('recipient choice after the chosen member is lost', () => {
  const members = [member('active'), { ...member('active'), agentId: 'agent-2' }]
  const agents = [agent('active'), { ...agent('paused'), agentId: 'agent-2' }]

  it('asks again instead of leaving the choice to the service or the reply author', () => {
    expect(recipientProblem([], undefined, agents, members, true)).toBe('picker')
    expect(recipientProblem([], 'agent-1', agents, members, true)).toBe('picker')
    expect(recipientProblem([], undefined, agents, members)).toBeUndefined()
  })

  it('sends to a new choice and reports when nobody is left', () => {
    expect(recipientProblem(['agent-1'], undefined, agents, members, true)).toBeUndefined()
    expect(recipientProblem([], undefined, [agent('paused')], [member('paused')], true)).toBe(
      'none',
    )
  })

  it('prefers explicit mentions over an unavailable reply author', () => {
    expect(recipientProblem(['agent-1'], 'agent-2', agents, members)).toBeUndefined()
    expect(recipientProblem([], 'agent-2', agents, members)).toBe('reply')
    expect(recipientProblem(['agent-1', 'agent-2'], undefined, agents, members)).toBe('mention')
  })
})

describe('repeating a send with an unknown outcome', () => {
  const pending = {
    requestId: 'request-1',
    content: 'Hello',
    mentions: ['agent-1'],
    everyone: false,
    selection: [],
    fileIds: [],
  }
  const attempt = {
    content: 'Hello',
    everyone: false,
    selection: [],
    fileIds: [],
    picked: undefined,
    replyToMessageId: undefined,
  }

  it('repeats an inferred recipient whatever the members are now', () => {
    expect(repeatsPendingSend(pending, attempt)).toBe(true)
    expect(repeatsPendingSend({ ...pending, selection: ['agent-1'] }, attempt)).toBe(false)
  })

  it('recognizes a prompted recipient selected explicitly on retry without dropping others', () => {
    const explicit = { ...attempt, selection: ['agent-1'] }
    expect(repeatsPendingSend(pending, explicit)).toBe(true)
    expect(repeatsPendingSend({ ...pending, mentions: ['agent-1', 'agent-2'] }, explicit)).toBe(
      false,
    )
  })

  it('starts a new request when the message or the chosen recipient differs', () => {
    expect(repeatsPendingSend(pending, { ...attempt, content: 'Bye' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, everyone: true })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, fileIds: ['file-1'] })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, replyToMessageId: 'm1' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, selection: ['agent-2'] })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, picked: 'agent-2' })).toBe(false)
    expect(repeatsPendingSend(pending, { ...attempt, picked: 'agent-1' })).toBe(true)
  })
})
