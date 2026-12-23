import { describe, expect, test } from 'vite-plus/test'
import { reconcileServerEdits, type McpServerEdits } from './mcp-server-edits.js'

type Saved = Parameters<typeof reconcileServerEdits>[0]

function saved(change: Partial<Saved> = {}, revision = 1, name = 'Linear'): Saved {
  return {
    server: { serverId: 's', revision, name, endpoint: 'https://a.test' },
    enabledToolIds: ['a'],
    readOnly: true,
    tools: ['a', 'b'].map((toolId) => ({ toolId, present: true, rejection: null })),
    ...change,
  }
}

const fresh = reconcileServerEdits(saved(), undefined)
const selecting = (ids: string[], write = false): McpServerEdits => ({
  ...fresh,
  tools: { ...fresh.tools, value: { ids, write } },
})
const naming = (name: string): McpServerEdits => ({
  ...fresh,
  meta: { ...fresh.meta, value: { ...fresh.meta.base, name } },
})

describe('reconcileServerEdits', () => {
  test('follows saved values without edits', () => {
    const next = reconcileServerEdits(saved({ enabledToolIds: ['b'] }, 1, 'New'), fresh)
    expect(next.meta.value.name).toBe('New')
    expect(next.tools.value).toEqual({ ids: ['b'], write: false })
  })

  test('keeps the edits of one section while the other follows', () => {
    const next = reconcileServerEdits(saved({ enabledToolIds: ['b'] }, 1, 'New'), naming('Mine'))
    expect(next.meta.value.name).toBe('Mine')
    expect(next.tools.value.ids).toEqual(['b'])
  })

  test('an edit that was saved elsewhere follows the next saved value', () => {
    const tools = reconcileServerEdits(saved({ enabledToolIds: ['b', 'a'] }), selecting(['a', 'b']))
    expect(reconcileServerEdits(saved(), tools).tools.value.ids).toEqual(['a'])
    const meta = reconcileServerEdits(saved({}, 1, 'Mine'), naming('Mine'))
    expect(reconcileServerEdits(saved({}, 1, 'New'), meta).meta.value.name).toBe('New')
  })

  test('a selected tool that disappears is not selected again when it returns', () => {
    const gone = saved({ tools: [{ toolId: 'a', present: true, rejection: null }] })
    const next = reconcileServerEdits(gone, selecting(['a', 'b'], true))
    expect(reconcileServerEdits(saved(), next).tools.value).toEqual({ ids: ['a'], write: true })
  })

  test('a new server revision discards every edit', () => {
    const current = saved({}, 2)
    expect(reconcileServerEdits(current, naming('Mine'))).toEqual(
      reconcileServerEdits(current, undefined),
    )
  })
})
