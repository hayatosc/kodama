import {
  agentIdentity,
  type AgentIdentity,
  type AgentPose,
  type AgentProp,
} from '#entities/agent/index.js'
import type { AgentPresetSummary } from '@kodama/agents/protocol'

export type PresetLook = {
  identity: AgentIdentity
  idlePose: AgentPose
  hoverPose: AgentPose
  prop?: AgentProp
}

const PRESET_POSES: Readonly<Record<string, Omit<PresetLook, 'identity'>>> = {
  'agent-architect': {
    idlePose: 'work',
    hoverPose: 'happy',
    prop: 'lens',
  },
  'memory-agent': {
    idlePose: 'write',
    hoverPose: 'happy',
    prop: 'pen',
  },
}

export function presetLook({
  id,
  kind,
  avatar,
}: Pick<AgentPresetSummary, 'id' | 'kind' | 'avatar'>): PresetLook {
  return {
    identity: agentIdentity(id, { kind }, avatar),
    ...(PRESET_POSES[id] ?? { idlePose: 'idle', hoverPose: 'happy' }),
  }
}
