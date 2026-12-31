import { expect, it } from 'vite-plus/test'
import { deletedFiles, lastFileStep } from './deleted-files.js'

const step = (key: string, name: string, artifactId: string) => ({
  kind: 'tool' as const,
  key,
  entryId: 1,
  timestamp: 1,
  toolCallId: key,
  name,
  args: { artifactId },
})
const done = (result: unknown) => ({
  state: 'done' as const,
  result: JSON.stringify(result),
  durationMs: 1,
})

it('keeps the last deletion of each file that was really deleted', () => {
  const found = deletedFiles({
    items: [
      step('first', 'delete_artifact', 'a'),
      step('again', 'delete_artifact', 'a'),
      step('waiting', 'delete_artifact', 'b'),
      step('failed', 'delete_artifact', 'c'),
      step('read', 'read_artifact', 'd'),
      step('old', 'delete_artifact', 'e'),
    ],
    tools: {
      first: done({ deleted: true, filename: 'a.txt' }),
      again: done({ deleted: true, filename: 'a.txt' }),
      waiting: done({ status: 'deferred' }),
      failed: { ...done({ deleted: true }), state: 'error' },
      read: done({ deleted: true }),
      old: done({ deleted: true }),
    },
  })
  expect(Object.fromEntries(found)).toEqual({
    again: { artifactId: 'a', filename: 'a.txt' },
    old: { artifactId: 'e' },
  })
})

it('tells apart the states before and after a restore', () => {
  const items = [step('drop', 'delete_artifact', 'a'), step('back', 'delete_artifact', 'a')]
  const drop = done({ deleted: true, filename: 'a.txt' })
  const running = { state: 'running' as const, result: '', durationMs: 0 }
  const back = done({ restored: true, filename: 'a.txt' })
  expect(lastFileStep({ items, tools: { drop, back: running } })).toBe('drop')
  expect(lastFileStep({ items, tools: { drop, back } })).toBe('back')
  expect([...deletedFiles({ items, tools: { drop, back } }).keys()]).toEqual(['drop'])
})
