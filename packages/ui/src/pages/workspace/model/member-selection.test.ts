import { describe, expect, it } from 'vite-plus/test'
import {
  memberActive,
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
