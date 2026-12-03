import { describe, expect, it } from 'vite-plus/test'
import { parseSettingsHash, settingsHash, type SettingsRoute } from './settings-route.js'

const AGENT = '019abf00-0000-7000-8000-000000000001'

describe('parseSettingsHash', () => {
  it('leaves the dialog closed for any other fragment', () => {
    for (const hash of ['', '#', '#settingsx', '#other/settings']) {
      expect(parseSettingsHash(hash)).toBeUndefined()
    }
  })

  it('reads the section, the agent, and the new-agent form', () => {
    expect(parseSettingsHash('#settings')).toEqual({})
    expect(parseSettingsHash('#settings/usage')).toEqual({ section: 'usage' })
    expect(parseSettingsHash(`#settings/agents/${AGENT.toUpperCase()}`)).toEqual({
      section: 'agents',
      agentId: AGENT,
    })
    expect(parseSettingsHash('#settings/agents/new')).toEqual({
      section: 'agents',
      newAgent: true,
    })
  })

  it('falls back to the nearest place it can show for a mistyped fragment', () => {
    expect(parseSettingsHash('#settings/unknown')).toEqual({})
    expect(parseSettingsHash('#settings/usage/extra')).toEqual({})
    expect(parseSettingsHash('#settings/agents/not-a-uuid')).toEqual({ section: 'agents' })
    expect(parseSettingsHash(`#settings/agents/${AGENT}/more`)).toEqual({})
  })
})

describe('settingsHash', () => {
  it('writes what parseSettingsHash reads back', () => {
    const routes: SettingsRoute[] = [
      {},
      { section: 'credentials' },
      { section: 'agents' },
      { section: 'agents', agentId: AGENT },
      { section: 'agents', newAgent: true },
    ]
    for (const route of routes) expect(parseSettingsHash(settingsHash(route))).toEqual(route)
  })
})
