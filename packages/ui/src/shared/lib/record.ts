/**
 * Plain-object check for untrusted JSON.
 *
 * @module
 */

/** A JSON object. Arrays are objects in JavaScript, so they are not records. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
