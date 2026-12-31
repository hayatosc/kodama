import type { AgentEnv } from '../../env.ts'
import type { LocalDb } from '../../agent/local-db/local.ts'

export interface WorkingMemoryDeps {
  serialize?: <T>(operation: () => Promise<T>) => Promise<T>
  checkToolCall?: () => void
  env: Pick<AgentEnv, 'MEMORY_DB' | 'AGENTS' | 'ARCHIVE'>
  agentId: () => string
  local: () => Promise<LocalDb>
  sharedSpaces: () => Promise<readonly string[]>
  workspaceId?: () => string | undefined
  now?: () => number
}
