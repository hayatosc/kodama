import type { AgentColor, AgentPose } from '#entities/agent/@x/message.js'

export type PeerSender = {
  name: string
  color: AgentColor
  pose?: AgentPose
}

export type ToolCallState = 'pending' | 'running' | 'done' | 'error'
