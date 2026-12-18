import { expect, it } from 'vite-plus/test'
import { findMcpPreset } from './presets.ts'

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
