import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Harness } from '@earendil-works/pi-durable'
import type { HarnessSettings } from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import { createAgentOptions } from '../domains/agent/config.ts'
import { testCredentialStore } from './credentials.ts'
import { newAgentId } from './management.ts'

export async function withHarness<T>(
  settings: HarnessSettings | undefined,
  run: (harness: Harness, state: DurableObjectState) => Promise<T>,
): Promise<T> {
  const agentId = await newAgentId()
  return runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
    const options = createAgentOptions(env, [], undefined, await testCredentialStore(agentId))
    const baseSettings =
      typeof options.settings === 'function' ? options.settings() : options.settings
    const storage = await openDurableObjectSqliteStorage(state.storage)
    const harness = await Harness.open(
      storage,
      { ...options, settings: { ...baseSettings, ...settings } },
      BACKGROUND_CONTEXT,
    )
    try {
      return await run(harness, state)
    } finally {
      await state.storage.deleteAlarm()
      await harness.close(BACKGROUND_CONTEXT)
    }
  })
}
