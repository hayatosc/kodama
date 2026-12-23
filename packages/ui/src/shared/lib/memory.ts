import type { MemoryKind } from '@kodama/agents/protocol'

export const MEMORY_KIND_WORDS: Record<MemoryKind, string> = {
  fact: '事実',
  instruction: '指示',
  event: '出来事',
  task: 'タスク',
}
