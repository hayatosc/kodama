import { describe, expect, it } from 'vite-plus/test'
import { ACCESSORIES, PLUMAGES, WORKING_COLORS, agentIdentity } from './avatar.js'

const working = { kind: 'working' } as const

describe('agentIdentity', () => {
  it('reserves one look each for the main agent and the dedicated agents', () => {
    const main = agentIdentity('a', { kind: 'working', main: true })
    const dedicated = agentIdentity('a', { kind: 'dedicated' })
    expect(main).toEqual(agentIdentity('b', { kind: 'working', main: true }))
    expect(main.color).toBe('ink')
    expect(dedicated).toEqual(agentIdentity('b', { kind: 'dedicated' }))
    expect(dedicated.color).toBe('system')
  })

  it('keeps an agent’s look stable', () => {
    expect(agentIdentity('7f3a9c21-4d1e-7b8a-9c3f-2e6d8a1b5c07', working)).toEqual(
      agentIdentity('7f3a9c21-4d1e-7b8a-9c3f-2e6d8a1b5c07', working),
    )
  })

  it('replaces only the chosen parts', () => {
    const derived = agentIdentity('agent-1', working)
    expect(agentIdentity('agent-1', working, { accessory: 'mortarboard' })).toEqual({
      ...derived,
      accessory: 'mortarboard',
    })
    expect(agentIdentity('a', { kind: 'working', main: true }, { accessory: 'beret' })).toEqual({
      color: 'ink',
      plumage: 'capped',
      accessory: 'beret',
    })
  })

  it('spreads working agents over every combination of color, plumage, and accessory', () => {
    const looks = new Set(
      Array.from({ length: 10_000 }, (_, index) => {
        const { color, plumage, accessory } = agentIdentity(`agent-${index}`, working)
        return `${color} ${plumage} ${accessory}`
      }),
    )
    expect(looks.size).toBe(WORKING_COLORS.length * PLUMAGES.length * ACCESSORIES.length)
  })
})
