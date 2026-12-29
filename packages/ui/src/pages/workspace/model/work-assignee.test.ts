import { describe, expect, it } from 'vite-plus/test'
import {
  initialWorkAssignee,
  isWorkAssigneeAvailable,
  workAssigneeOnSourceChange,
} from './work-assignee.js'

const members = [{ agentId: 'research' }, { agentId: 'reviewer' }]

describe('work assignee selection', () => {
  it('preselects the only explicitly addressed active member', () => {
    expect(initialWorkAssignee({ mentions: ['reviewer'] }, members)).toBe('reviewer')
    expect(initialWorkAssignee({ mentions: ['research'] }, members)).toBe('research')
  })

  it('does not substitute another member for an unavailable sole addressee', () => {
    expect(initialWorkAssignee({ mentions: ['archived'] }, members)).toBe('')
    expect(isWorkAssigneeAvailable('', members)).toBe(false)
  })

  it('keeps existing defaults for unaddressed, multiple-recipient and everyone messages', () => {
    expect(initialWorkAssignee(undefined, members)).toBe('research')
    expect(initialWorkAssignee({ mentions: [] }, members)).toBe('research')
    expect(initialWorkAssignee({ mentions: ['research', 'reviewer'] }, members)).toBe('research')
    expect(initialWorkAssignee({ mentions: ['reviewer'], everyone: true }, members)).toBe(
      'research',
    )
  })

  it('keeps a manual choice across source changes and validates availability at confirmation', () => {
    const changed = workAssigneeOnSourceChange({
      manual: true,
      current: 'research',
      source: { mentions: ['reviewer'] },
      activeMembers: members,
    })
    expect(changed).toBe('research')
    expect(isWorkAssigneeAvailable(changed, members)).toBe(true)
    expect(isWorkAssigneeAvailable(changed, [{ agentId: 'reviewer' }])).toBe(false)
  })

  it('recomputes the initial selection on source change until the operator changes it manually', () => {
    expect(
      workAssigneeOnSourceChange({
        manual: false,
        current: 'research',
        source: { mentions: ['reviewer'] },
        activeMembers: members,
      }),
    ).toBe('reviewer')
  })
})
