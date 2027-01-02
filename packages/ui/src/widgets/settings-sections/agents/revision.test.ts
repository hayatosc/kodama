import { expect, test } from 'vite-plus/test'
import { agentRows } from '#testing/settings.js'
import { registryRevision } from './revision.js'

test('an identical poll keeps the revision; a save or an applied version moves it', () => {
  const rows = agentRows.map((row) => ({ ...row }))
  const before = registryRevision(0, rows)
  expect(
    registryRevision(
      0,
      rows.map((row) => ({ ...row })),
    ),
  ).toBe(before)
  expect(registryRevision(1, rows)).not.toBe(before)
  const [first, ...rest] = rows
  if (!first) throw new Error('Missing agent')
  const applied = { ...first, appliedVersion: first.appliedVersion + 1 }
  expect(registryRevision(0, [applied, ...rest])).not.toBe(before)
})

test('a missing row differs from a present one', () => {
  const [first] = agentRows
  expect(registryRevision(0, [undefined])).not.toBe(registryRevision(0, [first]))
})
