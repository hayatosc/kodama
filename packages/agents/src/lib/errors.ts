export function safeFailure(error: unknown): string {
  return error instanceof TypeError
    ? 'TypeError'
    : error instanceof Error
      ? 'Error'
      : 'Unknown failure'
}

export function errorText(error: unknown): string {
  const parts: string[] = []
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    parts.push(current.message)
  }
  return parts.join('\n')
}

export function isConstraintError(error: unknown): boolean {
  return /constraint/i.test(errorText(error))
}
