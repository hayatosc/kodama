import { expect, it } from 'vite-plus/test'
import { askAll, MAX_MORE } from './batch.ts'

it('asks for every part at the same time and keeps the error of one beside the answers', async () => {
  const waiting = new Map<string, (text: string) => void>()
  const answer = askAll('query', 'a', ['b', 'a', 'c'], (query) => {
    const { promise, resolve } = Promise.withResolvers<string>()
    waiting.set(query, resolve)
    return promise
  })
  expect([...waiting.keys()]).toEqual(['a', 'b', 'c'])
  for (const [query, resolve] of waiting)
    resolve(JSON.stringify(query === 'b' ? { error: 'timeout' } : { data: { answer: query } }))
  expect(JSON.parse(await answer)).toEqual({
    results: [
      { query: 'a', data: { answer: 'a' } },
      { query: 'b', error: 'timeout' },
      { query: 'c', data: { answer: 'c' } },
    ],
  })
})

it('returns the answer to a single part as it is and bounds how many run', async () => {
  const asked: string[] = []
  const ask = async (url: string) => {
    asked.push(url)
    return '{"data":1}'
  }
  expect(await askAll('url', 'only', [], ask)).toBe('{"data":1}')
  asked.length = 0
  await askAll(
    'url',
    'first',
    Array.from({ length: 20 }, (_, index) => `${index}`),
    ask,
  )
  expect(asked).toHaveLength(1 + MAX_MORE)
})
