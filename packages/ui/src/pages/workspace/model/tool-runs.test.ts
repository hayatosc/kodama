import { expect, test } from 'vite-plus/test'
import { foldToolRuns, toolRunView } from './tool-runs.js'
import type { TurnItem } from './transcript.js'

const tool = (key: string, name = 'web_search'): TurnItem => ({
  kind: 'tool',
  key,
  timestamp: 0,
  toolCallId: key,
  name,
  args: {},
})
const thinking = (key: string): TurnItem => ({ kind: 'thinking', key, text: key })
const reply = (key: string): TurnItem => ({ kind: 'assistant', key, text: key })
const shape = (items: ReturnType<typeof foldToolRuns>) =>
  items.map((item) => (item.kind === 'run' ? item.items.map(({ key }) => key) : item.key))

test('folds neighbouring calls with the thoughts between them', () => {
  const items = [
    thinking('a'),
    tool('b'),
    thinking('c'),
    tool('d'),
    thinking('e'),
    reply('f'),
    tool('g'),
    reply('h'),
  ]
  expect(shape(foldToolRuns(items, () => true))).toEqual(['a', ['b', 'c', 'd'], 'e', 'f', 'g', 'h'])
})

test('keeps a call the reader must see out of the run', () => {
  const items = [tool('a'), tool('b'), tool('c'), tool('d'), tool('e')]
  expect(shape(foldToolRuns(items, (item) => item.key !== 'c'))).toEqual([
    ['a', 'b'],
    'c',
    ['d', 'e'],
  ])
})

test('keeps work that changes something in view', () => {
  const items = [tool('a'), tool('b'), tool('c', 'schedule_task'), tool('d', 'remember')]
  expect(shape(foldToolRuns(items, () => true))).toEqual([['a', 'b'], 'c', 'd'])
})

const call = (name: string, state: 'pending' | 'running' | 'done' | 'error', summary = '') => ({
  name,
  view: { state, summary, durationMs: 0 },
})

test('names the call in progress, then counts the finished ones', () => {
  expect(
    toolRunView([
      call('ウェブ検索', 'done'),
      call('ウェブ検索', 'running', '東京の天気'),
      call('ページ', 'pending'),
    ]),
  ).toMatchObject({ name: 'ウェブ検索', summary: '東京の天気、ほか1件', running: {} })
  expect(
    toolRunView([call('ウェブ検索', 'done'), call('ウェブ検索', 'done'), call('ページ', 'error')]),
  ).toEqual({ name: '作業 3件', summary: 'ウェブ検索 2件、ページ 1件（1件は失敗）' })
})
