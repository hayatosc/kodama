import { expect, test } from 'vite-plus/test'
import { agentRows } from '#testing/settings.js'
import { undoableChange } from './agent-change.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const [agent] = agentRows
if (!agent) throw new Error('Missing agent')
const { agentId, displayName } = agent
const version = agent.desiredVersion
const edited = { agentId, displayName, version, undo: { version: version - 1 } }
const renamed = { ...edited, undo: { displayName: '前の名前' } }

test.each([edited, renamed])('offers to undo the newest change', (receipt) => {
  expect(undoableChange(receipt, agentRows)).toEqual({ agentId, version, undo: receipt.undo })
})

test.each<[string, unknown, Partial<AgentSummary>]>([
  ['a newer change replaced it', edited, { desiredVersion: version + 1 }],
  ['the agent was renamed again', renamed, { displayName: '別の名前' }],
  ['the agent is archived', edited, { status: 'archived' }],
  ['the record cannot be undone', { ...edited, undo: undefined }, {}],
])('offers nothing when %s', (_, receipt, change) => {
  expect(undoableChange(receipt, [{ ...agent, ...change }])).toBeUndefined()
})
