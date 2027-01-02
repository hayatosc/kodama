import { expect, test, vi } from 'vite-plus/test'
import { createWorkspacePresentation } from './workspace-presentation.js'

test('reply snippets count grapheme clusters at the boundary as one character', () => {
  const presentation = createWorkspacePresentation({
    agents: () => [],
    mainAgentId: () => undefined,
    memberMap: () => new Map(),
    messages: () => [],
    turns: () => [],
    archived: () => false,
    activeMembers: () => [],
  })
  const preview = `${'a'.repeat(47)}🌱`
  expect(presentation.snippet(preview)).toBe(preview)
  expect(presentation.snippet(`${preview}b`)).toBe(`${preview}…`)
  for (const cluster of ['🇯🇵', '👩‍💻', 'é']) {
    const clustered = `${'a'.repeat(47)}${cluster}`
    expect(presentation.snippet(clustered)).toBe(clustered)
    expect(presentation.snippet(`${clustered}b`)).toBe(`${clustered}…`)
  }
})

test('reply snippets stay bounded and cluster-safe without Intl.Segmenter', async () => {
  const intl = {}
  Object.setPrototypeOf(intl, Intl)
  Object.defineProperty(intl, 'Segmenter', { value: undefined })
  vi.stubGlobal('Intl', intl)
  vi.resetModules()
  try {
    const { createWorkspacePresentation: createFallbackPresentation } =
      await import('./workspace-presentation.js')
    const presentation = createFallbackPresentation({
      agents: () => [],
      mainAgentId: () => undefined,
      memberMap: () => new Map(),
      messages: () => [],
      turns: () => [],
      archived: () => false,
      activeMembers: () => [],
    })
    expect(presentation.snippet('a'.repeat(80))).toBe(`${'a'.repeat(48)}…`)
    for (const cluster of ['🇯🇵', '👩‍💻', 'é']) {
      const clustered = `${'a'.repeat(47)}${cluster}`
      expect(presentation.snippet(clustered)).toBe(clustered)
      expect(presentation.snippet(`${clustered}b`)).toBe(`${clustered}…`)
    }
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})
