import { obj, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { memoryDb, readableScopes } from '../../memory/store/db.ts'
import { searchMemory } from '../../memory/store/search.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'

export function memorySearchTool(deps: WorkingMemoryDeps): ToolRegistration {
  return defineTool({
    name: 'memory_search',
    description:
      'Search your long-term memory and the shared memory for facts, instructions, events, and tasks saved earlier.',
    parameters: obj({ query: str({ minLength: 1, maxLength: 500 }) }, { open: true }),
    replay: 'safe',
    execute: async ({ query }) => {
      const spaces = await deps.sharedSpaces()
      deps.checkToolCall?.()
      const records = await searchMemory(memoryDb(deps.env.MEMORY_DB), {
        query,
        scopes: readableScopes(deps.agentId(), spaces, deps.workspaceId?.()),
        forAgent: deps.agentId(),
        now: deps.now?.() ?? Date.now(),
      })
      const lines =
        records.length === 0
          ? 'No matching memory.'
          : records.map((record) => `- [${record.kind}] ${record.content}`).join('\n')
      return { output: [{ type: 'text', text: lines }] }
    },
  })
}
