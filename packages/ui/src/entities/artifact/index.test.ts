import { expect, test } from 'vite-plus/test'
import { artifactFormat } from './index.js'

const formatOf = (filename: string, mediaType: string) =>
  artifactFormat({ artifactId: 'a', filename, mediaType, size: 1, createdAt: 0, expiresAt: 1 })

test('text files preview as text and specific formats keep their own preview', () => {
  expect(formatOf('memo.txt', 'text/plain; charset=utf-8')).toBe('テキスト')
  expect(formatOf('設定', 'text/plain')).toBe('テキスト')
  expect(formatOf('data.json', 'application/json')).toBe('テキスト')
  expect(formatOf('main.py', 'application/octet-stream')).toBe('テキスト')
  expect(formatOf('report.md', 'text/plain')).toBe('Markdown')
  expect(formatOf('page.html', 'text/html')).toBe('HTML')
})

test('binary files have no preview', () => {
  expect(formatOf('raw.bin', 'application/octet-stream')).toBeUndefined()
  expect(formatOf('sheet.xlsx', 'application/vnd.ms-excel')).toBeUndefined()
})
