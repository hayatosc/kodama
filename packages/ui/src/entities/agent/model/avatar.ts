export const WORKING_COLORS = [
  'orange',
  'yellow',
  'green',
  'teal',
  'sky',
  'blue',
  'violet',
  'plum',
  'pink',
  'red',
  'brown',
] as const

export type AgentColor = (typeof WORKING_COLORS)[number] | 'ink' | 'system'

export const POSES = [
  'idle',
  'listen',
  'work',
  'write',
  'happy',
  'live',
  'tilt',
  'surprised',
  'stretch',
  'worried',
  'error',
  'sleep',
  'paused',
] as const

export type AgentPose = (typeof POSES)[number]

export type AgentProp = 'lens' | 'pen' | 'letter'

export type AgentMark = '?' | '!'

type EyeKind = 'open' | 'closed' | 'happy' | 'wide' | 'cross' | 'worried'

export function defaultProp(pose: AgentPose): AgentProp | undefined {
  if (pose === 'work') return 'lens'
  if (pose === 'write') return 'pen'
  return undefined
}

export function eyesOf(pose: AgentPose): EyeKind {
  if (pose === 'sleep' || pose === 'paused') return 'closed'
  if (pose === 'happy' || pose === 'live') return 'happy'
  if (pose === 'surprised') return 'wide'
  if (pose === 'error') return 'cross'
  if (pose === 'worried') return 'worried'
  return 'open'
}

export function liftsWings(pose: AgentPose): boolean {
  return pose === 'happy' || pose === 'live' || pose === 'stretch'
}

export function scaleOf(pose: AgentPose): number {
  if (liftsWings(pose)) return 0.84
  if (pose === 'listen' || pose === 'surprised') return 0.85
  if (pose === 'tilt') return 0.8
  if (pose === 'work' || pose === 'worried') return 0.88
  return 0.93
}

export function badgeOf(pose: AgentPose): 'live' | 'error' | undefined {
  if (pose === 'live') return 'live'
  if (pose === 'error' || pose === 'worried') return 'error'
  return undefined
}

export function isHome(pose: AgentPose): boolean {
  return pose === 'sleep' || pose === 'paused'
}

export type AgentLook = {
  color: AgentColor
  pose: AgentPose
  prop?: AgentProp | null
  mark?: AgentMark
}

export function agentColor(
  agentId: string,
  role: { kind: 'working' | 'dedicated'; main?: boolean },
): AgentColor {
  if (role.kind === 'dedicated') return 'system'
  if (role.main === true) return 'ink'
  let hash = 0
  for (const char of agentId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return WORKING_COLORS[hash % WORKING_COLORS.length] ?? 'blue'
}
