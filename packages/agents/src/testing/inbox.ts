import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, vi } from 'vite-plus/test'
import { Agent } from '../domains/agent/agent.ts'
import { setAlarm } from '../domains/agent/runtime/alarms.ts'

const silenceAlarms = () => vi.spyOn(Agent.prototype, 'alarm').mockResolvedValue()

let silenced: ReturnType<typeof silenceAlarms> | undefined

export function holdAlarms(): void {
  beforeEach(() => {
    silenced = silenceAlarms()
  })
  afterEach(() => {
    silenced = undefined
  })
}

export async function wakeInbox(agentId: string): Promise<void> {
  await runInDurableObject(env.AGENTS.getByName(agentId), async (instance, state) => {
    await setAlarm(state.storage, 'inbox', Date.now() - 1)
    silenced?.mockRestore()
    const woken = instance.alarm()
    if (silenced) silenced = silenceAlarms()
    await woken
  })
}
