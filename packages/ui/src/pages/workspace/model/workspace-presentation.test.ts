import { expect, test } from 'vite-plus/test'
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
