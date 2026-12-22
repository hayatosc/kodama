import {
  DEDICATED_IDENTITY,
  agentIdentity,
  type AgentIdentity,
  type AgentPose,
  type AgentProp,
} from '#entities/agent/index.js'

export type PresetLook = {
  identity: AgentIdentity
  idlePose: AgentPose
  hoverPose: AgentPose
  prop?: AgentProp
}

const PRESET_LOOKS: Readonly<Record<string, PresetLook>> = {
  'agent-architect': {
    identity: { color: 'yellow', plumage: 'capped', accessory: 'none' },
    idlePose: 'work',
    hoverPose: 'happy',
    prop: 'lens',
  },
  'memory-agent': {
    identity: DEDICATED_IDENTITY,
    idlePose: 'write',
    hoverPose: 'happy',
    prop: 'pen',
  },
}

export function presetLook(presetId: string): PresetLook {
  return (
    PRESET_LOOKS[presetId] ?? {
      identity: agentIdentity(presetId, { kind: 'working' }),
      idlePose: 'idle',
      hoverPose: 'happy',
    }
  )
}
