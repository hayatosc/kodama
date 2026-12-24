import { describe, expect, it } from 'vite-plus/test'
import { createMemoryListEpoch, memoryMoveTargets } from './memory-panel.js'

const scopes = ['workspace:room', 'shared:global', 'agent:a']

describe('workspace memory panel helpers', () => {
  it('filters move destinations by record constraints while keeping the current scope', () => {
    expect(
      memoryMoveTargets({ scope: 'workspace:room', required: true, overrides: false }, scopes),
    ).toEqual(['workspace:room', 'shared:global'])
    expect(
      memoryMoveTargets({ scope: 'shared:global', required: false, overrides: true }, scopes),
    ).toEqual(['shared:global', 'agent:a'])
    expect(
      memoryMoveTargets({ scope: 'agent:a', required: false, overrides: false }, scopes),
    ).toEqual(scopes)
    expect(
      memoryMoveTargets({ scope: 'agent:paused', required: false, overrides: true }, [
        'workspace:room',
        'shared:global',
        'agent:a',
      ]),
    ).toEqual(['agent:paused', 'agent:a'])
  })

  it('discards a pending page response after refresh or reopen', () => {
    const epoch = createMemoryListEpoch()
    const pending = epoch.begin()
    expect(epoch.current(pending)).toBe(true)
    epoch.invalidate()
    expect(epoch.current(pending)).toBe(false)
    const next = epoch.begin()
    expect(epoch.current(next)).toBe(true)
  })
})
