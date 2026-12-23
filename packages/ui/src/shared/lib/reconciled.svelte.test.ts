import { expect, test } from 'vite-plus/test'
import { reconciled } from './reconciled.svelte.js'

type Draft = { base: string; value: string }

const follow = (base: string, draft: Draft | undefined): Draft => ({
  base,
  value: draft && draft.value !== draft.base ? draft.value : base,
})

test('every saved value moves the draft on, so an edit ends once it was saved', () => {
  let saved = $state<string | undefined>()
  const draft = reconciled(() => saved, follow, { latest: { base: 'a', value: 'b' } })
  expect(draft.current).toEqual({ base: 'a', value: 'b' })
  saved = 'b'
  expect(draft.current).toEqual({ base: 'b', value: 'b' })
  saved = undefined
  expect(draft.current).toEqual({ base: 'b', value: 'b' })
  saved = 'c'
  expect(draft.current).toEqual({ base: 'c', value: 'c' })
})

test('a later reader continues from the assigned draft', () => {
  let saved = $state('a')
  const kept = {}
  reconciled(() => saved, follow, kept).current = { base: 'a', value: 'mine' }
  saved = 'b'
  expect(reconciled(() => saved, follow, kept).current).toEqual({ base: 'b', value: 'mine' })
})
