import { describe, expect, it } from 'vite-plus/test'
import { AGENT_TOOL_NAMES } from '../../protocol/tool-policy.ts'
import { agentTools } from './index.ts'

describe('agent tool catalog', () => {
  it('matches the protocol-owned tool names', () => {
    expect(agentTools.map((tool) => tool.name).sort()).toEqual([...AGENT_TOOL_NAMES].sort())
  })
})
