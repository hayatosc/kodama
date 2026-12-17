import type { AgentEnv } from './env.ts'
import { MEMORY_AGENT_NAME } from './memory/jobs.ts'
import { Agent } from './agent/agent.ts'
import { MemoryAgent } from './agent/dedicated/memory/agent.ts'

const DEDICATED_AGENTS: ReadonlyMap<string, typeof Agent> = new Map([
  [MEMORY_AGENT_NAME, MemoryAgent],
])

export class AgentObject extends Agent {
  constructor(ctx: DurableObjectState, env: AgentEnv) {
    const Dedicated = ctx.id.name === undefined ? undefined : DEDICATED_AGENTS.get(ctx.id.name)
    if (Dedicated !== undefined) return new Dedicated(ctx, env)
    super(ctx, env)
  }
}
