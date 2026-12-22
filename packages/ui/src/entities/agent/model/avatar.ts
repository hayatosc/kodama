import type { AvatarChoice } from '@kodama/agents/protocol'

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

export type WorkingColor = (typeof WORKING_COLORS)[number]

export type AgentColor = WorkingColor | 'ink' | 'system'

export const PLUMAGES = ['capped', 'longTailedTit', 'chick', 'whitehead', 'barnOwl'] as const

export type AgentPlumage = (typeof PLUMAGES)[number]

export const ACCESSORIES = [
  'none',
  'tuft',
  'leaf',
  'flower',
  'ribbon',
  'bowTie',
  'mortarboard',
  'beret',
  'strawHat',
  'headphones',
] as const

export type AgentAccessory = (typeof ACCESSORIES)[number]

export const COLOR_WORDS: Record<WorkingColor, string> = {
  orange: 'オレンジ',
  yellow: '黄色',
  green: '緑',
  teal: '青緑',
  sky: '空色',
  blue: '青',
  violet: '紫',
  plum: '赤紫',
  pink: 'ピンク',
  red: '赤',
  brown: '茶色',
}

export const PLUMAGE_WORDS: Record<AgentPlumage, string> = {
  capped: 'ことり',
  longTailedTit: 'シマエナガ',
  chick: 'ひよこ',
  whitehead: 'しろあたま',
  barnOwl: 'メンフクロウ',
}

export const ACCESSORY_WORDS: Record<AgentAccessory, string> = {
  none: 'なし',
  tuft: 'はね毛',
  leaf: '葉っぱ',
  flower: '花',
  ribbon: 'リボン',
  bowTie: '蝶ネクタイ',
  mortarboard: '博士帽',
  beret: 'ベレー帽',
  strawHat: '麦わら帽子',
  headphones: 'ヘッドホン',
}

export type AgentIdentity = {
  color: AgentColor
  plumage: AgentPlumage
  accessory: AgentAccessory
}

export const MAIN_IDENTITY: AgentIdentity = { color: 'ink', plumage: 'capped', accessory: 'none' }

export const DEDICATED_IDENTITY: AgentIdentity = {
  color: 'system',
  plumage: 'capped',
  accessory: 'none',
}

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

const HATS: readonly AgentAccessory[] = ['leaf', 'mortarboard', 'beret', 'strawHat']

export function wearsHat(accessory: AgentAccessory): boolean {
  return HATS.includes(accessory)
}

export function badgeOf(pose: AgentPose): 'live' | 'error' | undefined {
  if (pose === 'live') return 'live'
  if (pose === 'error' || pose === 'worried') return 'error'
  return undefined
}

export function isHome(pose: AgentPose): boolean {
  return pose === 'sleep' || pose === 'paused'
}

export type AgentLook = AgentIdentity & {
  pose: AgentPose
  prop?: AgentProp | null
  mark?: AgentMark
}

export function agentIdentity(
  agentId: string,
  role: { kind: 'working' | 'dedicated'; main?: boolean },
  choice?: AvatarChoice,
): AgentIdentity {
  return { ...defaultIdentity(agentId, role), ...choice }
}

function defaultIdentity(
  agentId: string,
  role: { kind: 'working' | 'dedicated'; main?: boolean },
): AgentIdentity {
  if (role.kind === 'dedicated') return DEDICATED_IDENTITY
  if (role.main === true) return MAIN_IDENTITY
  return avatarFrom(agentId)
}

export function avatarFrom(seed: string): Required<AvatarChoice> {
  let remaining = hashOf(seed)
  const pick = <T>(options: readonly [T, ...T[]]): T => {
    const picked = options[remaining % options.length] ?? options[0]
    remaining = Math.floor(remaining / options.length)
    return picked
  }
  return {
    color: pick(WORKING_COLORS),
    plumage: pick(PLUMAGES),
    accessory: pick(ACCESSORIES),
  }
}

function hashOf(text: string): number {
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash
}
