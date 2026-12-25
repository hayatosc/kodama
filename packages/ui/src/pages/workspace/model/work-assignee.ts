export interface WorkAssigneeSource {
  mentions: readonly string[]
  everyone?: boolean
}

export interface WorkAssigneeMember {
  agentId: string
}

export function initialWorkAssignee(
  source: WorkAssigneeSource | undefined,
  activeMembers: readonly WorkAssigneeMember[],
): string {
  if (source === undefined || source.everyone === true || source.mentions.length !== 1) {
    return activeMembers[0]?.agentId ?? ''
  }
  const addressed = source.mentions[0]
  return activeMembers.some((member) => member.agentId === addressed) ? (addressed ?? '') : ''
}

export function workAssigneeOnSourceChange(input: {
  manual: boolean
  current: string
  source: WorkAssigneeSource | undefined
  activeMembers: readonly WorkAssigneeMember[]
}): string {
  if (input.manual) return input.current
  return initialWorkAssignee(input.source, input.activeMembers)
}

export function isWorkAssigneeAvailable(
  memberId: string,
  activeMembers: readonly WorkAssigneeMember[],
): boolean {
  return activeMembers.some((member) => member.agentId === memberId)
}
