/**
 * The record guard rejects arrays and null, which `typeof` reports as objects.
 *
 * @module
 */
import { expect, it } from 'vite-plus/test'
import { isRecord } from './record.ts'

it('accepts plain objects and rejects arrays, null, and primitives', () => {
  expect(isRecord({ kind: 'note' })).toBe(true)
  expect(isRecord({})).toBe(true)
  expect(isRecord([])).toBe(false)
  expect(isRecord(null)).toBe(false)
  expect(isRecord('note')).toBe(false)
  expect(isRecord(undefined)).toBe(false)
})
