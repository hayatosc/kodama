export const WORK_OBJECT_PREFIX = 'work:'

export function workObjectName(agentId: string, workId: string): string {
  return `${WORK_OBJECT_PREFIX}${agentId}:${workId}`
}

export function isWorkObjectName(name: string): boolean {
  return name.startsWith(WORK_OBJECT_PREFIX)
}

export function workObjectAgentId(name: string): string {
  if (!isWorkObjectName(name)) throw new TypeError('Not a work object')
  const rest = name.slice(WORK_OBJECT_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0) throw new TypeError('Invalid work object name')
  return rest.slice(0, separator)
}

export function workObjectWorkId(name: string): string {
  if (!isWorkObjectName(name)) throw new TypeError('Not a work object')
  const rest = name.slice(WORK_OBJECT_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0 || separator === rest.length - 1)
    throw new TypeError('Invalid work object name')
  return rest.slice(separator + 1)
}
