import { describe, expect, it } from 'vite-plus/test'
import { parseSettingsHash, settingsHash, type SettingsRoute } from './settings-route.js'

const AGENT = '019abf00-0000-7000-8000-000000000001'
const SERVER = '019abf00-0000-7000-8000-000000000010'

describe('parseSettingsHash', () => {
  it('leaves the dialog closed for any other fragment', () => {
    for (const hash of ['', '#', '#settingsx', '#other/settings']) {
      expect(parseSettingsHash(hash)).toBeUndefined()
    }
  })

  it('reads the section, the agent, the credential provider, and the MCP server', () => {
    expect(parseSettingsHash('#settings')).toEqual({})
    expect(parseSettingsHash('#settings/usage')).toEqual({ section: 'usage' })
    expect(parseSettingsHash('#settings/credentials')).toEqual({ section: 'credentials' })
    expect(parseSettingsHash('#settings/credentials/OpenAI')).toEqual({
      section: 'credentials',
      provider: 'openai',
    })
    expect(parseSettingsHash('#settings/credentials/google-ai-ultra')).toEqual({
      section: 'credentials',
      provider: 'google-ai-ultra',
    })
    expect(parseSettingsHash('#settings/mcp')).toEqual({ section: 'mcp' })
    expect(parseSettingsHash(`#settings/agents/${AGENT.toUpperCase()}`)).toEqual({
      section: 'agents',
      agentId: AGENT,
    })
    expect(parseSettingsHash(`#settings/mcp/${SERVER.toUpperCase()}`)).toEqual({
      section: 'mcp',
      serverId: SERVER,
    })
  })

  it('falls back to the nearest place it can show for a mistyped fragment', () => {
    expect(parseSettingsHash('#settings/unknown')).toEqual({ section: 'agents' })
    expect(parseSettingsHash('#settings/usage/extra')).toEqual({ section: 'agents' })
    expect(parseSettingsHash('#settings/agents/new')).toEqual({ section: 'agents' })
    expect(parseSettingsHash('#settings/agents/not-a-uuid')).toEqual({ section: 'agents' })
    expect(parseSettingsHash(`#settings/agents/${AGENT}/more`)).toEqual({ section: 'agents' })
    expect(parseSettingsHash('#settings/credentials/123-invalid')).toEqual({
      section: 'credentials',
    })
    expect(parseSettingsHash('#settings/credentials/openai/more')).toEqual({ section: 'agents' })
    expect(parseSettingsHash('#settings/mcp/not-a-uuid')).toEqual({ section: 'mcp' })
    expect(parseSettingsHash(`#settings/mcp/${SERVER}/more`)).toEqual({ section: 'agents' })
  })
})

describe('settingsHash', () => {
  it('writes what parseSettingsHash reads back', () => {
    const routes: SettingsRoute[] = [
      {},
      { section: 'credentials' },
      { section: 'credentials', provider: 'openai' },
      { section: 'mcp' },
      { section: 'mcp', serverId: SERVER },
      { section: 'agents' },
      { section: 'agents', agentId: AGENT },
    ]
    for (const route of routes) expect(parseSettingsHash(settingsHash(route))).toEqual(route)
  })
})
