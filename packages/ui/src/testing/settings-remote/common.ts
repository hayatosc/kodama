import { savedAgents, scenario, type SettingsRead } from '../settings.js'
import type { AgentSummary } from '@kodama/agents/protocol'

export interface Read<T> {
  readonly current: T | undefined
  readonly error: { message: string } | undefined
  readonly loading: boolean
  refresh(): Promise<void>
}

export function read<T>(name: SettingsRead, answer: () => T): Read<T> {
  const failed = scenario.failing.includes(name)
  return {
    get current() {
      return failed ? undefined : answer()
    },
    error: failed ? { message: 'agents Worker に届きませんでした (503)' } : undefined,
    loading: false,
    refresh: () => (failed ? Promise.reject(new Error('503')) : Promise.resolve()),
  }
}

export function answer<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 400))
}

export function agentOf(agentId: string): AgentSummary {
  const found =
    savedAgents.get(agentId) ?? scenario.agents.find((agent) => agent.agentId === agentId)
  if (!found) throw new Error(`No mock agent ${agentId}`)
  return found
}

export function readNow<T>(name: SettingsRead, value: () => T): Promise<T> {
  if (scenario.failing.includes(name))
    return Promise.reject(new Error('agents Worker に届きませんでした (503)'))
  return answer(value())
}
