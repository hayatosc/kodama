import { expect, test } from 'vite-plus/test'
import { held } from './last-value.svelte.js'

test('keeps the last value while the source has none', () => {
  let source = $state<string | undefined>()
  const value = held(() => source, 'initial')
  expect(value.current).toBe('initial')
  source = 'first'
  expect(value.current).toBe('first')
  source = undefined
  expect(value.current).toBe('first')
  source = 'second'
  expect(value.current).toBe('second')
})

test('makes one fresh value per opening', () => {
  let open = $state(false)
  const form = held(() => (open ? { name: '' } : undefined), { name: '' })
  open = true
  const first = form.current
  first.name = 'typed'
  open = false
  expect(form.current).toBe(first)
  open = true
  expect(form.current).toEqual({ name: '' })
})
