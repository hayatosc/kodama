import { expect, it } from 'vite-plus/test'
import { capabilityRows, confirmation, setConfirmation, toggleCapability } from './capabilities.js'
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
  { name: 'create_agent', description: '', enabled: true, policy: 'auto', standardPolicy: 'auto' },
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
  const restored = setConfirmation(allowed, 'standard')
  expect(restored).toEqual(rows)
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

it('counts an agent that always confirms changes to others under its overall choice', () => {
  const update = {
    name: 'update_agent_config',
    description: '',
    enabled: true,
    policy: 'ask',
    standardPolicy: 'auto',
  } as const
  expect(confirmation([...rows, update])).toBe('standard')
  const relaxed = setConfirmation([...rows, update], 'allow')
  expect(relaxed.at(-1)?.policy).toBe('auto')
  expect(confirmation(relaxed)).toBe('allow')
  expect(setConfirmation(relaxed, 'ask').at(-1)?.policy).toBe('ask')
})
