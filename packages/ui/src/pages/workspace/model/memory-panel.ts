import type { WorkspaceMemoryView } from '@kodama/agents/protocol'

export function memoryMoveTargets(
  memory: Pick<WorkspaceMemoryView, 'scope' | 'required' | 'overrides'>,
  scopes: readonly string[],
): string[] {
  const targets = scopes.filter((scope) => {
    if (scope === memory.scope) return true
    if (memory.required && !scope.startsWith('shared:')) return false
    if (memory.overrides && !scope.startsWith('agent:')) return false
    return true
  })
  return targets.includes(memory.scope) ? targets : [memory.scope, ...targets]
}

export function createMemoryListEpoch() {
  let epoch = 0
  return {
    begin(): number {
      epoch += 1
      return epoch
    },
    invalidate(): void {
      epoch += 1
    },
    current(token: number): boolean {
      return token === epoch
    },
  }
}
