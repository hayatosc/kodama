import type { ContextPoint } from '#shared/lib/context-menu.js'

export type AgentMenuTarget = {
  agentId: string
  trigger: HTMLElement
  point?: ContextPoint | undefined
}
