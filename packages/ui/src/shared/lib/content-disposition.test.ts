import { expect, test } from 'vite-plus/test'
import { contentDisposition } from './content-disposition.js'

test('carries any stored filename in one safe header value', () => {
  expect(contentDisposition(`売上 "9月" (最終)'.csv`)).toBe(
    "attachment; filename*=UTF-8''%E5%A3%B2%E4%B8%8A%20%229%E6%9C%88%22%20%28%E6%9C%80%E7%B5%82%29%27.csv",
  )
  expect(contentDisposition('\ud800.txt')).toBe("attachment; filename*=UTF-8''%EF%BF%BD.txt")
})
