import { expect, it } from 'vite-plus/test'
import { createExecutionContext, createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import AgentService from '../../index.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { readConsistencyCursors } from '../consistency.repository.ts'
import { listAgentsAfterCursor } from '../registry.repository.ts'

it('advances the settings sweep past a full page and wraps', async () => {
  for (let i = 0; i < 21; i++) await newAgentId()
  const rows = await listAgentsAfterCursor(management, '', 40)
  expect(rows.length).toBeGreaterThan(20)
  const cursor = async () =>
    (await readConsistencyCursors(management)).get('settings_migration_cursor')
  const service = new AgentService(createExecutionContext(), { ...env, CLI_TOKEN: '' })
  const tick = () =>
    service.scheduled(
      createScheduledController({ scheduledTime: Date.now(), cron: '*/10 * * * *' }),
    )
  await tick()
  expect(await cursor()).toBe(rows[19]?.agentId)
  await tick()
  expect(await cursor()).toBeUndefined()
})
