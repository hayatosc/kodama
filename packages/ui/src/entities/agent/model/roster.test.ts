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

it('takes only the server-marked main agent', () => {
  expect(mainAgentOf([summary('a'), summary('b', { slug: 'assistant' })])).toBeUndefined()
  expect(mainAgentOf([summary('x'), summary('y')])).toBeUndefined()
  expect(
    mainAgentOf([summary('x', { status: 'deleting', main: true }), summary('y', { main: false })]),
  ).toBeUndefined()
  expect(mainAgentOf([summary('m', { kind: 'dedicated', main: true })])).toBeUndefined()
  expect(mainAgentOf([summary('x', { main: true }), summary('y', { main: false })])).toBe('x')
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
