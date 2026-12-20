import { expect, it } from 'vite-plus/test'
import { credentialCall } from '../../testing/credentials.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { readConsistencyCursors } from '../consistency.repository.ts'
import { listAgentsAfterCursor } from '../registry.repository.ts'
import { reconcileStoredSettings } from './reconcile.service.ts'

it('advances the settings sweep past a full page and wraps', async () => {
  for (let i = 0; i < 21; i++) await newAgentId()
  const rows = await listAgentsAfterCursor(management, '', 40)
  expect(rows.length).toBeGreaterThan(20)
  const cursor = async () =>
    (await readConsistencyCursors(management)).get('settings_migration_cursor')
  await reconcileStoredSettings(credentialCall())
  expect(await cursor()).toBe(rows[19]?.agentId)
  await reconcileStoredSettings(credentialCall())
  expect(await cursor()).toBeUndefined()
})
