/**
 * Checks how an approval request prints arguments and its deadline.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { formatArguments, formatDeadline } from './approval.js'

describe('formatArguments', () => {
  test('indents JSON and leaves anything else as it is', () => {
    expect(formatArguments('{"code":"print(1)"}')).toBe('{\n  "code": "print(1)"\n}')
    expect(formatArguments('not json')).toBe('not json')
  })
})

describe('formatDeadline', () => {
  test('writes the date and the time', () => {
    expect(formatDeadline(new Date(2026, 10, 26, 9, 5).getTime())).toBe('11/26 09:05')
  })
})
