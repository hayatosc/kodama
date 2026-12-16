import { expect, it } from 'vite-plus/test'
import {
  capabilityRows,
  confirmation,
  setConfirmation,
  standardCapabilities,
  toggleCapability,
} from './capabilities.js'
import type { AgentTool } from './profile.js'

const rows: AgentTool[] = [
  { name: 'web_search', description: '', enabled: true, policy: 'allow', standardPolicy: 'allow' },
  { name: 'web_fetch', description: '', enabled: false, policy: 'deny', standardPolicy: 'allow' },
  {
    name: 'delete_artifact',
    description: '',
    enabled: true,
    policy: 'auto',
    standardPolicy: 'auto',
  },
  { name: 'create_agent', description: '', enabled: true, policy: 'ask', standardPolicy: 'ask' },
  { name: 'mcp_registration', description: '', enabled: false, policy: 'deny' },
  { name: 'mcp_external', description: '', enabled: true, policy: 'ask', external: true },
  { name: 'remember', description: '', enabled: false, policy: 'allow', locked: true },
]

it('preserves partial and denied capabilities until explicitly enabled', () => {
  const [web] = capabilityRows(rows)
  if (!web) throw new Error('Missing web capability')
  expect(web.partial).toBe(true)
  expect(confirmation(rows)).toBe('standard')
  const ask = setConfirmation(rows, 'ask')
  expect(ask[1]).toEqual(rows[1])
  expect(confirmation(ask)).toBe('ask')
  const off = toggleCapability(ask, web.names, false)
  expect(capabilityRows(off)[0]?.checked).toBe(false)
  expect(toggleCapability(off, web.names, true)[1]).toMatchObject({ enabled: true, policy: 'ask' })
})

it('restores catalog policies without granting external or memory permissions', () => {
  const allowed = setConfirmation(rows, 'allow')
  expect(confirmation(allowed)).toBe('allow')
  expect(allowed.slice(4)).toEqual(rows.slice(4))
  const restored = standardCapabilities(allowed)
  expect(restored[1]).toMatchObject({ enabled: true, policy: 'allow' })
  expect(restored.slice(2)).toEqual(rows.slice(2))
  expect(confirmation(restored)).toBe('standard')
  expect(
    confirmation([
      ...restored,
      {
        name: 'contact_agent',
        description: '',
        enabled: true,
        policy: 'ask',
        standardPolicy: 'auto',
      },
    ]),
  ).toBeUndefined()
})
