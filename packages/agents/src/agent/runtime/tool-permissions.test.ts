/** Intersection of the published authority and held tool restrictions. @module */
import { expect, it } from 'vite-plus/test'
import { narrowToolPermissions, type ToolPermissions } from './tool-permissions.ts'

it('never grants a new tool, account, memory write, or lower approval requirement', () => {
  const selected = {
    serverId: 'a',
    serverRevision: 1,
    toolId: 'search',
    modelName: 'mcp_a_search',
    digest: 'digest',
    credentialId: 'account',
  }
  const applied: ToolPermissions = {
    tools: ['current_time', 'create_agent', selected.modelName],
    mcp: [selected],
    toolPolicy: { current_time: 'auto' },
    memoryPolicy: { remember: true, extract: true },
  }
  const held: ToolPermissions = {
    tools: ['execute_code', 'create_agent', selected.modelName],
    mcp: [{ ...selected, credentialId: 'other' }],
    toolPolicy: { current_time: 'allow', create_agent: 'allow', execute_code: 'deny' },
    memoryPolicy: { remember: false, extract: false },
  }
  const ceiling = narrowToolPermissions(applied, held)
  expect(ceiling).toEqual({
    tools: ['create_agent'],
    mcp: [],
    toolPolicy: { current_time: 'auto', create_agent: 'ask', execute_code: 'deny' },
    memoryPolicy: { remember: false, extract: true },
  })
  expect(narrowToolPermissions(ceiling, applied)).toEqual(ceiling)
  expect(narrowToolPermissions(applied, applied).mcp).toEqual([selected])
})
