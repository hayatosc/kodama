/**
 * Checks how an approval request prints arguments and its deadline.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { formatArguments, formatDeadline, proposedPermissions } from './approval.js'

test('uses only a recognized creation preset, defaulting legacy proposals to standard', () => {
  expect(proposedPermissions('{"permissions":"web"}')).toBe('web')
  expect(proposedPermissions('{"permissions":"ask"}')).toBe('ask')
  expect(proposedPermissions('{"extraTools":["contact_agent"]}')).toBe('standard')
  expect(proposedPermissions('{"permissions":"allow"}')).toBe('standard')
  expect(proposedPermissions('not json')).toBe('standard')
})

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
