import { describe, expect, test } from 'vite-plus/test'
import { streamKeyFor } from '#shared/lib/agent-stream.js'

describe('agent event stream', () => {
  test('keeps the directory connection open when only a workspace handler is registered', () => {
    expect(streamKeyFor('', undefined, true)).toBe('|ws:')
    expect(streamKeyFor('', undefined, false)).toBe('')
  })
})
