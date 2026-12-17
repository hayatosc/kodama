import { v7 } from 'uuid'

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function uuidv7(now: number = Date.now()): string {
  return v7({ msecs: now })
}

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}
