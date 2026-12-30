import { expect, test } from 'vite-plus/test'
import { preview } from './preview.js'

test('uses a readable title without Markdown markers, links or fenced code', () => {
  expect(preview('---\n\n### **依頼**の[確認](https://example.org)')).toBe('依頼の確認')
  expect(preview('- [ ] 来週の準備')).toBe('来週の準備')
  expect(preview('| 項目 | **今月** |\n|---|:-:|\n| 売上 | 1 |')).toBe('項目 今月')
  expect(preview('```ts\nconst a = 1\n```\nこのコードをレビューして')).toBe(
    'このコードをレビューして',
  )
  expect(preview('```sh\nls\n```')).toBe('コード')
  expect(preview('  ')).toBe('')
})

test('truncates previews without splitting a supplementary character', () => {
  expect(preview('あ🐦いうえ', 3)).toBe('あ🐦…')
  expect(preview('あ🐦い', 3)).toBe('あ🐦い')
})

test('shows what follows a heading, and the heading only when nothing does', () => {
  expect(preview('## 決まったこと\n\n- **発売日**は3月17日')).toBe('発売日は3月17日')
  expect(preview('## 決まったこと\n\n### 日程')).toBe('決まったこと')
})
