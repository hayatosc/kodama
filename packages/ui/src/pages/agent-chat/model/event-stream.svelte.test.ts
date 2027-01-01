import { describe, expect, test } from 'vite-plus/test'
import { streamKeyFor } from '../../../widgets/app-shell/model/view-models.js'

describe('agent event stream', () => {
  test('keeps the directory connection open when only a workspace handler is registered', () => {
    expect(streamKeyFor('', undefined, true)).toBe('|ws:')
    expect(streamKeyFor('', undefined, false)).toBe('')
  })
})
