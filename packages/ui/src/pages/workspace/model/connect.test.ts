import { describe, expect, it } from 'vite-plus/test'
import { mainAgentOf } from '#entities/agent/index.js'
import {
  applyEdit,
  editOf,
  isSavable,
  modelFor,
  modelOptions,
  parseAgentFrame,
  reconnectDelay,
  rebaseEdit,
  RECONNECT_MAX_MS,
  HEALTHY_STREAM_MS,
  providerOptions,
  sameEdit,
  selectedAgentOf,
  sendRefusal,
  shownSettings,
  sidebarRows,
  streamKeyOf,
  streamOpenDuration,
  refreshMcpLabels,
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
    summary('a'),
    summary('b'),
    summary('c', { status: 'paused' }),
    summary('d', { status: 'deleting' }),
    summary('m', { kind: 'dedicated' }),
  ]

  it('keeps the main agent selected after renames and falls back to the oldest active agent', () => {
    expect(mainAgentOf(agents, 'b')).toBe('b')
    expect(mainAgentOf(agents, 'd')).toBe('a')
    expect(mainAgentOf([summary('x'), summary('y')])).toBe('x')
    expect(mainAgentOf([summary('x', { displayName: 'Renamed' }), summary('y')], 'y')).toBe('y')
    expect(
      mainAgentOf([summary('new', { createdAt: 5 }), summary('first', { createdAt: 1 })]),
    ).toBe('first')
    expect(mainAgentOf([summary('paused', { status: 'paused' }), summary('active')])).toBe('active')
    expect(mainAgentOf([summary('m', { kind: 'dedicated' })])).toBeUndefined()
  })
  it('shows each agent in its chosen avatar', () => {
    const rows = sidebarRows(
      [
        summary('a', { avatar: { color: 'sky', plumage: 'chick', accessory: 'beret' } }),
        summary('b', { avatar: { accessory: 'mortarboard' } }),
      ],
      {},
      'b',
    )
    expect(rows.map((row) => row.avatar)).toMatchObject([
      { color: 'sky', plumage: 'chick', accessory: 'beret' },
      { color: 'ink', plumage: 'capped', accessory: 'mortarboard' },
    ])
  })

  it('lists everything but deleted agents, resting in their registry state', () => {
    const rows = sidebarRows(agents, { a: 3 }, 'b', ['b'])
    expect(rows.filter((row) => row.awaitingReply).map((row) => row.agentId)).toEqual(['b'])
    expect(rows.map((row) => row.agentId)).toEqual(['a', 'b', 'c', 'm'])
    expect(rows.find((row) => row.agentId === 'a')).toMatchObject({ unread: 3, status: 'live' })
    expect(rows.find((row) => row.agentId === 'b')?.avatar.color).toBe('ink')
    expect(rows.find((row) => row.agentId === 'c')).toMatchObject({
      status: 'paused',
      avatar: { pose: 'paused' },
      latest: '一時停止中',
    })
    expect(rows.find((row) => row.agentId === 'm')).toMatchObject({
      avatar: { color: 'system' },
      latest: '記憶をまとめる係です',
    })
  })
})

describe('selectedAgentOf', () => {
  it('drops a chosen agent the registry no longer lists for the main agent', () => {
    const rows = sidebarRows([summary('a'), summary('b')], {}, 'b')
    expect(selectedAgentOf(rows, 'a', 'b')).toBe('a')
    expect(selectedAgentOf(rows, undefined, 'b')).toBe('b')
    const afterDelete = sidebarRows([summary('a', { status: 'deleting' }), summary('b')], {}, 'b')
    expect(selectedAgentOf(afterDelete, 'a', 'b')).toBe('b')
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
      { name: 'create_agent', description: 'Create an agent', enabled: false, policy: 'ask' },
      expect.objectContaining({ name: 'memory_search', enabled: true, locked: true }),
      expect.objectContaining({ name: 'remember', enabled: true, locked: true }),
      ...['history_search', 'skill_read', 'task_write', 'task_read'].map((name) =>
        expect.objectContaining({ name, enabled: true, locked: true }),
      ),
    ])
  })

  it('keeps sparse legacy policies and tool order on an unrelated edit', () => {
    const saved = { ...settings, tools: ['create_agent', 'web_search'], toolPolicy: {} }
    const edit = editOf(saved, toolRows(catalog, saved))
    const model = { provider: 'xai', modelId: 'grok-4.3' }
    expect(applyEdit(saved, { ...edit, ...model })).toEqual({ ...saved, model })
  })

  it('keeps extension membership independent of the remember gate and each tool policy', () => {
    const base = {
      ...settings,
      memoryPolicy: { ...settings.memoryPolicy, remember: false },
      toolPolicy: { ...settings.toolPolicy, task_write: 'ask' as const },
    }
    const tools = toolRows(catalog, base)
    expect(tools.find((tool) => tool.name === 'remember')).toMatchObject({ enabled: false })
    expect(tools.find((tool) => tool.name === 'task_write')).toMatchObject({ policy: 'ask' })
    expect(applyEdit(base, editOf(base, tools)).tools).toEqual(base.tools)
  })

  it('offers each provider once and shows a retired model as a disabled option', () => {
    expect(providerOptions({ ...catalog, providerNames: { openai: 'OpenAI' } })[0]).toEqual({
      value: 'openai',
      label: 'OpenAI',
    })
    expect(providerOptions(catalog)).toEqual([{ value: 'openai' }, { value: 'xai' }])
    expect(providerOptions(catalog, 'anthropic')[0]).toEqual({ value: 'anthropic', disabled: true })
    expect(modelOptions(catalog, 'openai')).toEqual([
      { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { value: 'gpt-6-sol' },
    ])
    const saved = { provider: 'xai', modelId: 'grok-retired' }
    expect(modelOptions(catalog, 'xai', saved)[0]).toEqual({
      value: 'grok-retired',
      disabled: true,
    })
    expect(modelOptions(catalog, 'openai', saved).map((option) => option.value)).toEqual([
      'gpt-6-luna',
      'gpt-6-sol',
    ])
  })

  it('selects a model of the new provider when the provider changes', () => {
    expect(modelFor(catalog, 'xai', 'gpt-6-sol')).toBe('grok-4.3')
    expect(modelFor(catalog, 'openai', 'grok-4.3')).toBe('gpt-6-luna')
    expect(modelFor(catalog, 'openai', 'gpt-6-sol')).toBe('gpt-6-sol')
    expect(modelFor(catalog, 'xai', 'grok-retired')).toBe('grok-4.3')

    const tools = toolRows(catalog, settings)
    expect(isSavable(catalog, { provider: 'xai', modelId: 'gpt-6-luna', tools })).toBe(false)
    expect(isSavable(catalog, { provider: 'xai', modelId: 'grok-4.3', tools })).toBe(true)
    expect(isSavable(catalog, { provider: 'xai', modelId: 'grok-retired', tools })).toBe(false)
  })

  it('keeps selected tools the pane does not list when only the model changes', () => {
    const withMcp = { ...settings, tools: ['web_search', 'mcp_linear_search'] }
    const edit = { provider: 'xai', modelId: 'grok-4.3', tools: toolRows(catalog, withMcp) }
    expect(applyEdit(withMcp, edit).tools).toEqual(withMcp.tools)
    const off = edit.tools.map((tool) =>
      tool.name === 'web_search' ? { ...tool, enabled: false } : tool,
    )
    expect(applyEdit(withMcp, { ...edit, tools: off }).tools).toEqual(['mcp_linear_search'])
  })

  it('toggles each MCP server without exposing model names or changing approval policies', () => {
    const selected = {
      serverId: 's',
      serverRevision: 1,
      toolId: 'search',
      modelName: 'mcp_search',
      credentialId: 'c',
      digest: 'd',
    }
    const base = {
      ...settings,
      mcp: [
        selected,
        { ...selected, toolId: 'write', modelName: 'mcp_write' },
        { ...selected, serverId: 'b', toolId: 'other', modelName: 'mcp_other' },
      ],
      tools: [...settings.tools, 'mcp_search', 'mcp_write', 'mcp_other'],
      toolPolicy: { ...settings.toolPolicy, mcp_search: 'ask' as const },
    }
    const servers = [
      { serverId: 's', name: 'GitHub' },
      { serverId: 'b', name: 'Notion' },
    ]
    const rows = toolRows(catalog, base, servers)
    const draft = rows.map((row) =>
      row.description === 'GitHub' ? { ...row, enabled: false } : row,
    )
    const renamed = refreshMcpLabels(draft, [{ serverId: 's', name: 'Renamed' }])
    expect(renamed.filter((row) => row.external)).toMatchObject([
      { description: 'Renamed', enabled: false },
      { description: 'Notion', enabled: true },
    ])
    expect(rows.filter((row) => row.external)).toMatchObject([
      { description: 'GitHub', enabled: true },
      { description: 'Notion', enabled: true },
    ])
    const next = applyEdit(
      base,
      editOf(
        base,
        rows.map((row) => (row.description === 'GitHub' ? { ...row, enabled: false } : row)),
      ),
    )
    expect(next.mcp).toEqual(base.mcp)
    expect(next.tools).toEqual([...settings.tools, 'mcp_other'])
    expect(next.disabledMcpServerIds).toEqual(['s'])
    expect(next.toolPolicy).toEqual(base.toolPolicy)
    expect(
      toolRows(catalog, next, servers).find((row) => row.description === 'GitHub')?.enabled,
    ).toBe(false)
    const restored = applyEdit(next, editOf(next, rows))
    expect(restored.tools.toSorted()).toEqual(base.tools.toSorted())
    expect(restored.toolPolicy).toEqual(base.toolPolicy)
  })

  it('overwrites concurrent MCP confirmation edits only while writes are still eligible', () => {
    const pane = (writeConfirmation: 'mixed' | 'ask' | 'auto' | undefined) => ({
      ...settings.model,
      tools: [
        {
          name: 'mcp:s',
          description: 'GitHub',
          enabled: true,
          external: true,
          policy: 'allow' as const,
          writeConfirmation,
        },
      ],
    })
    const base = pane('mixed')
    const draft = pane('ask')
    expect(rebaseEdit(base, draft, pane('auto'))).toEqual(draft)
    expect(rebaseEdit(base, base, pane('auto'))).toEqual(pane('auto'))
    expect(rebaseEdit(base, draft, pane(undefined))).toEqual(pane(undefined))
  })

  it('switches legacy asks to auto only for writable, non-denied tools on the selected server', () => {
    const selected = {
      serverId: 's',
      serverRevision: 1,
      credentialId: 'c',
      digest: 'd',
      readOnly: false,
    }
    const base = {
      ...settings,
      mcp: [
        { ...selected, toolId: 'write', modelName: 'mcp_write' },
        { ...selected, toolId: 'read', modelName: 'mcp_read', readOnly: true },
        { ...selected, toolId: 'denied', modelName: 'mcp_denied' },
        { ...selected, toolId: 'other', modelName: 'mcp_other', serverId: 'b' },
      ],
      toolPolicy: {
        mcp_write: 'ask',
        mcp_read: 'ask',
        mcp_denied: 'deny',
        mcp_other: 'ask',
      } as const,
    }
    const servers = [{ serverId: 's', name: 'GitHub' }]
    const rows = toolRows(catalog, base, servers)
    expect(rows.find((row) => row.external)?.writeConfirmation).toBe('ask')
    const edit = editOf(
      base,
      rows.map((row) => (row.external ? { ...row, writeConfirmation: 'auto' as const } : row)),
    )
    expect(sameEdit(edit, editOf(base, rows))).toBe(false)
    const next = applyEdit(base, edit)
    expect(next.toolPolicy).toEqual({ ...base.toolPolicy, mcp_write: 'auto' })
    expect(sameEdit(edit, editOf(next, toolRows(catalog, next, servers)))).toBe(true)
    expect(applyEdit(next, editOf(next, rows)).toolPolicy).toEqual(base.toolPolicy)
  })

  it('keeps a model draft on newly assigned rows and does not restore a removed MCP policy', () => {
    const selection = {
      serverId: 's',
      serverRevision: 1,
      toolId: 't',
      modelName: 'old',
      credentialId: 'c',
      digest: 'd',
    }
    const original = {
      ...settings,
      tools: ['old'],
      mcp: [selection],
      toolPolicy: { old: 'ask' as const },
    }
    const latest = {
      ...settings,
      mcp: [{ ...selection, modelName: 'new' }],
      toolPolicy: { new: 'deny' as const, web_fetch: 'deny' as const },
    }
    const servers = [{ serverId: 's', name: 'GitHub' }]
    const rows = toolRows(catalog, original, servers)
    const draft = {
      provider: 'xai',
      modelId: 'grok-4.3',
      tools: rows.map((row) => (row.external ? { ...row, enabled: false } : row)),
    }
    const rebased = rebaseEdit({ ...original.model, tools: rows }, draft, {
      ...latest.model,
      tools: toolRows(catalog, latest, servers),
    })
    expect(applyEdit(latest, rebased).toolPolicy?.['web_fetch']).toBe('deny')
    expect(rebased.tools.filter((row) => row.external)).toMatchObject([
      { description: 'GitHub', enabled: false },
    ])
    expect(applyEdit(latest, rebased).model).toMatchObject({ provider: 'xai', modelId: 'grok-4.3' })
    expect(applyEdit(latest, rebased).toolPolicy).not.toHaveProperty('old')
    expect(applyEdit(latest, draft).toolPolicy).not.toHaveProperty('old')
  })

  it('merges membership and policy independently and keeps an unedited model pair', () => {
    const base = { ...settings.model, tools: toolRows(catalog, settings) }
    const draft = {
      ...base,
      tools: base.tools.map((row) =>
        row.name === 'web_fetch'
          ? { ...row, enabled: true }
          : row.name === 'web_search'
            ? { ...row, policy: 'auto' as const }
            : row,
      ),
    }
    const latest = {
      provider: 'xai',
      modelId: 'grok-4.3',
      tools: toolRows(catalog, { ...settings, tools: [], toolPolicy: { web_fetch: 'deny' } }),
    }
    const merged = rebaseEdit(base, draft, latest)
    expect(merged).toMatchObject({ provider: 'xai', modelId: 'grok-4.3' })
    expect(merged.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'web_fetch', enabled: true, policy: 'deny' }),
        expect.objectContaining({ name: 'web_search', enabled: false, policy: 'auto' }),
      ]),
    )
    expect(rebaseEdit(base, { ...draft, modelId: 'gpt-6-sol' }, latest)).toMatchObject({
      provider: 'openai',
      modelId: 'gpt-6-sol',
    })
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
      sharedSpaces: ['global'],
    })
    expect(next.toolPolicy).toMatchObject({ web_search: 'ask', remember: 'deny' })
    expect(sameEdit(edit, editOf(next, toolRows(catalog, next)))).toBe(true)
  })
})

describe('sendRefusal', () => {
  it('tells why only active working agents take messages', () => {
    expect(sendRefusal(summary('a'))).toBeUndefined()
    expect(sendRefusal(undefined)).toBeUndefined()
    for (const change of [
      { status: 'paused' },
      { status: 'pausing' },
      { status: 'archived' },
      { status: 'provisioning' },
      { kind: 'dedicated' },
    ] as const)
      expect(sendRefusal(summary('a', change))).toEqual(expect.any(String))
  })
})

describe('parseAgentFrame', () => {
  it('reads merged frames and ignores anything else', () => {
    expect(parseAgentFrame('{"agentId":"a","event":{"type":"run_end","inputs":[1]}}')).toEqual({
      agentId: 'a',
      event: { type: 'run_end', inputs: [1] },
    })
    for (const data of [
      'nope',
      '{}',
      '{"agentId":1,"event":{"type":"run_end","inputs":[1]}}',
      '{"agentId":"a"}',
      '{"agentId":"a","event":{"type":"x"}}',
      '{"agentId":"a","event":{"type":"run_end"}}',
      '{"agentId":"a","event":{"type":"snapshot","entries":[]}}',
    ])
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

  it('backs off through slow handshakes until a stream actually stays open', () => {
    let time = 0
    let wait = 0
    const failAfter = (openMs?: number) => {
      const source = new EventTarget()
      const openDuration = streamOpenDuration(source, () => time)
      time += HEALTHY_STREAM_MS
      if (openMs !== undefined) {
        source.dispatchEvent(new Event('open'))
        time += openMs
      }
      wait = reconnectDelay(wait, openDuration())
      return wait
    }
    expect([failAfter(), failAfter(), failAfter(1), failAfter(HEALTHY_STREAM_MS)]).toEqual([
      1000, 2000, 4000, 1000,
    ])
  })
})

describe('shownSettings', () => {
  it('shows no settings of a deleted agent once another one is selected in its place', () => {
    const saved = { agentId: 'a', version: 3 }
    expect(shownSettings(saved, 'a')).toBe(saved)
    expect(shownSettings(saved, 'b')).toBeUndefined()
    expect(shownSettings(undefined, 'b')).toBeUndefined()
  })
})
