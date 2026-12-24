import { expect, it } from 'vite-plus/test'
import { mainAgentOf } from './roster.js'
import type { AgentSummary } from '@kodama/agents/protocol'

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
    updatedAt: 0,
    ...change,
  }
}

it('takes the seed assistant as the main agent, or the first working agent', () => {
  expect(mainAgentOf([summary('a'), summary('b', { slug: 'assistant' })])).toBe('b')
  expect(mainAgentOf([summary('x'), summary('y')])).toBe('x')
  expect(mainAgentOf([summary('x', { status: 'deleting' }), summary('y')])).toBe('y')
  expect(mainAgentOf([summary('m', { kind: 'dedicated' })])).toBeUndefined()
})

it('uses the server main marker instead of slug or order when present', () => {
  expect(
    mainAgentOf([
      summary('a', { main: false }),
      summary('b', { slug: 'assistant', main: false }),
      summary('c', { main: true }),
    ]),
  ).toBe('c')
  expect(
    mainAgentOf([summary('a', { main: false }), summary('b', { main: false })]),
  ).toBeUndefined()
})
