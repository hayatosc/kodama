import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { createAgentModels } from '../control-plane/models.ts'
import { management } from '../testing/management.ts'
import { findMcpPreset, MCP_PRESETS } from './presets.ts'
import { manageMcp } from './registration/operations.service.ts'

it('reserves Worker OAuth configuration for GitHub', () => {
  expect(MCP_PRESETS).toHaveLength(10)
  for (const preset of MCP_PRESETS) {
    const bare = preset.endpoint.replace(/\/$/u, '')
    expect(findMcpPreset(bare)).toBe(preset)
    expect(findMcpPreset(`${bare}/`)).toBe(preset)
    expect(findMcpPreset(`${bare}//`)).toBeUndefined()
    expect(Boolean(preset.oauth)).toBe(preset.id === 'github')
  }
})

it.each(['vercel', 'stripe'])(
  'registers both root URL spellings for %s under one canonical endpoint',
  async (id) => {
    const endpoint = `https://mcp.${id}.com`
    const call = {
      env,
      db: management,
      models: createAgentModels(),
      source: 'operator' as const,
      now: Date.now(),
    }
    const add = (url: string) =>
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', { operation: 'add', name: id, endpoint: url })
    for (const url of [endpoint, `${endpoint}/`]) {
      expect(findMcpPreset(url)).toMatchObject({ id, endpoint: `${endpoint}/` })
    }
    const server = await add(`${endpoint}/`)
    expect(server).toMatchObject({ endpoint: `${endpoint}/` })
    await expect(add(endpoint)).resolves.toEqual(server)
    expect(findMcpPreset(`${endpoint}/other`)).toBeUndefined()
  },
)

it('recognizes the GitHub MCP endpoint with or without its trailing slash', () => {
  for (const url of ['https://api.githubcopilot.com/mcp/', 'https://API.githubcopilot.com/mcp'])
    expect(findMcpPreset(url)).toMatchObject({
      id: 'github',
      endpoint: 'https://api.githubcopilot.com/mcp/',
    })
})

it.each([
  'invalid',
  'http://api.githubcopilot.com/mcp/',
  'https://api.githubcopilot.com.example.org/mcp/',
  'https://api.githubcopilot.com@other.example/mcp/',
  'https://api.githubcopilot.com:8443/mcp/',
  'https://api.githubcopilot.com/mcp/other',
  'https://api.githubcopilot.com/mcp/?other',
])('does not select a preset for %s', (url) => {
  expect(findMcpPreset(url)).toBeUndefined()
})
