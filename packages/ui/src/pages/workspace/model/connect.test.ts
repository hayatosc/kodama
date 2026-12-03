import { describe, expect, it } from 'vite-plus/test'
import {
  applyEdit,
  editOf,
  mainAgentOf,
  modelOptions,
  parseAgentFrame,
  reconnectDelay,
  RECONNECT_MAX_MS,
  HEALTHY_STREAM_MS,
  providerOptions,
  sameEdit,
  sidebarRows,
  streamKeyOf,
  toolRows,
} from './connect.js'
import type { AgentCatalog, AgentSettings, AgentSummary } from '@kodama/agents/protocol'

function summary(agentId: string, change: Partial<AgentSummary> = {}): AgentSummary {
  return {
    agentId,
    kind: 'working',
    displayName: agentId,
    status: 'active',
    desiredVersion: 1,
    appliedVersion: 1,
    pending: false,
    createdAt: 0,
    updatedAt: Date.UTC(2026, 11, 2),
    ...change,
  }
}

const settings: AgentSettings = {
  schemaVersion: 1,
  model: { provider: 'openai', modelId: 'gpt-6-luna' },
  systemPrompt: 'Be helpful.',
  thinkingLevel: 'medium',
  tools: ['web_search'],
  sharedSpaces: ['global'],
  memoryPolicy: { extract: true, remember: true },
  credentials: { primary: { openai: 'credential' } },
  toolPolicy: { web_search: 'ask' },
}

const catalog: AgentCatalog = {
  tools: [
    { name: 'web_search', description: 'Search the web', policy: 'allow' },
    { name: 'web_fetch', description: 'Read a page', policy: 'allow' },
    { name: 'create_agent', description: 'Create an agent', policy: 'ask' },
  ],
  models: [
    { provider: 'openai', modelId: 'gpt-6-luna', name: 'GPT-6 Luna' },
    { provider: 'openai', modelId: 'gpt-6-sol', name: 'gpt-6-sol' },
    { provider: 'xai', modelId: 'grok-4.3', name: 'Grok 4.3' },
  ],
}

describe('registry rows', () => {
  const agents = [
    summary('a', { slug: 'helper' }),
    summary('b', { slug: 'assistant' }),
    summary('c', { status: 'paused' }),
    summary('d', { status: 'deleting' }),
    summary('m', { kind: 'dedicated' }),
  ]

  it('opens on the seed assistant, or the first working agent', () => {
    expect(mainAgentOf(agents)).toBe('b')
    expect(mainAgentOf([summary('x'), summary('y')])).toBe('x')
    expect(mainAgentOf([summary('m', { kind: 'dedicated' })])).toBeUndefined()
  })

  it('lists everything but deleted agents, resting in their registry state', () => {
    const rows = sidebarRows(agents, { a: 3 }, 'b')
    expect(rows.map((row) => row.agentId)).toEqual(['a', 'b', 'c', 'm'])
    expect(rows.find((row) => row.agentId === 'a')).toMatchObject({ unread: 3, status: 'live' })
    expect(rows.find((row) => row.agentId === 'b')?.avatar.color).toBe('ink')
    expect(rows.find((row) => row.agentId === 'c')).toMatchObject({
      status: 'paused',
      avatar: { pose: 'paused' },
      latest: '一時停止中',
    })
    expect(rows.find((row) => row.agentId === 'm')?.avatar.color).toBe('system')
  })
})

describe('streamKeyOf', () => {
  it('changes when a provisioning agent becomes readable', () => {
    const before = streamKeyOf([summary('b'), summary('a', { status: 'provisioning' })])
    const after = streamKeyOf([summary('b'), summary('a')])
    expect(before).toBe('b')
    expect(after).toBe('a,b')
  })

  it('leaves out dedicated and removed agents', () => {
    expect(
      streamKeyOf([
        summary('a', { status: 'archived' }),
        summary('d', { status: 'deleting' }),
        summary('m', { kind: 'dedicated' }),
      ]),
    ).toBe('a')
  })
})

describe('settings', () => {
  it('lists registered tools with their state, then the locked memory tools', () => {
    expect(toolRows(catalog, settings)).toEqual([
      { name: 'web_search', description: 'Search the web', enabled: true, policy: 'ask' },
      { name: 'web_fetch', description: 'Read a page', enabled: false, policy: 'allow' },
      // A tool the settings leave out takes the catalog's default policy.
      { name: 'create_agent', description: 'Create an agent', enabled: false, policy: 'ask' },
      expect.objectContaining({ name: 'memory_search', enabled: true, locked: true }),
      expect.objectContaining({ name: 'remember', enabled: true, locked: true }),
    ])
  })

  it('offers each provider once and keeps a model the catalog no longer lists', () => {
    expect(providerOptions(catalog)).toEqual([{ value: 'openai' }, { value: 'xai' }])
    expect(modelOptions(catalog, 'openai')).toEqual([
      { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { value: 'gpt-6-sol' },
    ])
    expect(modelOptions(catalog, 'xai', 'grok-retired')[0]).toEqual({ value: 'grok-retired' })
  })

  it('applies an edit to the model, enabled tools, and policies, and keeps the rest', () => {
    const tools = toolRows(catalog, settings).map((tool) =>
      tool.name === 'web_fetch'
        ? { ...tool, enabled: true }
        : tool.name === 'remember'
          ? { ...tool, policy: 'deny' as const }
          : tool,
    )
    const edit = { provider: 'xai', modelId: 'grok-4.3', tools }
    expect(sameEdit(edit, editOf(settings, toolRows(catalog, settings)))).toBe(false)
    const next = applyEdit(settings, edit)
    expect(next).toMatchObject({
      model: { provider: 'xai', modelId: 'grok-4.3' },
      tools: ['web_search', 'web_fetch'],
      systemPrompt: 'Be helpful.',
      credentials: settings.credentials,
    })
    expect(next.toolPolicy).toMatchObject({ web_search: 'ask', remember: 'deny' })
    expect(sameEdit(edit, editOf(next, toolRows(catalog, next)))).toBe(true)
  })
})

describe('parseAgentFrame', () => {
  it('reads merged frames and ignores anything else', () => {
    expect(parseAgentFrame('{"agentId":"a","event":{"type":"run_end"}}')).toEqual({
      agentId: 'a',
      event: { type: 'run_end' },
    })
    for (const data of ['nope', '{}', '{"agentId":1,"event":{"type":"x"}}', '{"agentId":"a"}'])
      expect(parseAgentFrame(data)).toBeUndefined()
  })
})

describe('reconnectDelay', () => {
  it('doubles the wait while the stream keeps failing, up to a limit', () => {
    let wait = 0
    const waits = []
    for (let attempt = 0; attempt < 8; attempt++) {
      wait = reconnectDelay(wait, 50)
      waits.push(wait)
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
    expect(Math.max(...waits)).toBe(RECONNECT_MAX_MS)
  })

  it('starts over after a connection that stayed open', () => {
    expect(reconnectDelay(16_000, HEALTHY_STREAM_MS)).toBe(1000)
  })
})
