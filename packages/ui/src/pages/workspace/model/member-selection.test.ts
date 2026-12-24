import { describe, expect, it } from 'vite-plus/test'
import { memberActive, singleMemberReplacementNeeded } from './member-selection.ts'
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
