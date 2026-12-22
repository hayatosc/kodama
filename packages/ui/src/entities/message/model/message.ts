import type { AgentIdentity, AgentPose } from '#entities/agent/@x/message.js'

export type PeerSender = AgentIdentity & {
  name: string
  pose?: AgentPose
}

export type ToolCallState = 'pending' | 'running' | 'done' | 'error'
