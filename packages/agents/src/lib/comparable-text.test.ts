import { expect, it } from 'vite-plus/test'
import { containsWords } from './comparable-text.ts'

it('compares letters and digits only and never matches empty words', () => {
  expect(containsWords('定例会は、毎週水曜日。', '「毎週水曜」')).toBe(true)
  expect(containsWords('会費は500円。', '水曜')).toBe(false)
  expect(containsWords('会費は500円。', '。')).toBe(false)
})
