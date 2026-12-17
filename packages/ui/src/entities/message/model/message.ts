import type { AgentColor, AgentPose } from '#entities/agent/@x/message.js'

export type PeerSender = {
  name: string
  hop: number
  color: AgentColor
  pose?: AgentPose
}

export type ToolCallState = 'pending' | 'running' | 'done' | 'error'
