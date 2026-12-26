import { expect, test } from 'vite-plus/test'
import { artifactFormat, officeFormat } from './index.js'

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

test('names Office files by the program that opens them', () => {
  const named = (filename: string) =>
    officeFormat({ artifactId: 'a', filename, mediaType: '', size: 1, createdAt: 0, expiresAt: 1 })
  expect(['案内.docx', '経費.XLSX', '会議.pptx', 'a.bin'].map(named)).toEqual([
    'Word',
    'Excel',
    'PowerPoint',
    undefined,
  ])
})
