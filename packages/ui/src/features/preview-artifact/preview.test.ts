import { expect, it } from 'vite-plus/test'
import { parseCsv } from './csv.js'
import { previewDocument } from './preview.js'
import { decodeText } from './text.js'

it('bounds CSV cells and preserves quoted fields as text', () => {
  expect(parseCsv('\uFEFF"a,b","line\nbreak",=42').rows).toEqual([['a,b', 'line\nbreak', '=42']])
  const data = parseCsv(('x,'.repeat(60) + '\n').repeat(210))
  expect(data.truncated).toBe(true)
  expect(data.rows).toHaveLength(200)
  expect(data.rows[0]).toHaveLength(50)
})

it('shows a CSV whose quotes are not balanced', () => {
  expect(parseCsv('品名,数\n12"モニター,3').rows).toEqual([
    ['品名', '数'],
    ['12"モニター', '3'],
  ])
})

it('reads the encodings Japanese spreadsheets write', () => {
  expect(decodeText(new TextEncoder().encode('売上'))).toBe('売上')
  expect(decodeText(Uint8Array.of(0x94, 0x84, 0x8f, 0xe3))).toBe('売上')
  expect(decodeText(Uint8Array.of(0xff, 0xfe, 0xf2, 0x58, 0x0a, 0x4e))).toBe('売上')
})

it('puts a restrictive policy ahead of styles and preserves static charts and embedded images', () => {
  const doc = previewDocument(
    '<head id="x"><style>body{color:red}</style></head><svg viewBox="0 0 1 1"><rect width="1" /></svg><img src="data:image/png;base64,YQ==">',
  )
  expect(doc).toContain('<head><meta http-equiv="Content-Security-Policy"')
  expect(doc).toContain("default-src 'none'")
  expect(doc).toContain('<style>body{color:red}</style>')
  expect(doc).toContain('<rect width="1">')
  expect(doc).toContain('data:image/png;base64,YQ==')
})

it('removes navigations, remote resources, script execution and nested browsing contexts', () => {
  const doc =
    previewDocument(`<html manifest="/tracker"><base href="https://example.org"><meta http-equiv="refresh" content="0;url=/">
  <a href="/" ping="/" target="_self">link</a><form action="/"><button formaction="/">send</button></form>
  <iframe srcdoc="test"></iframe><script>alert(1)</script><img src="/" srcset="/" onerror="alert(1)" dynsrc="/tracker" lowsrc="/tracker" longdesc="/tracker">
  <table><tr><td background="/tracker">data</td></tr></table>
  <svg><a xlink:href="/"><text>chart</text><animate attributeName="href"/></a></svg>`)
  expect(doc).not.toMatch(
    /href|refresh|ping=|target=|<form|<script|<iframe|src=|srcset|onerror|animate/,
  )
  expect(doc).not.toContain('/tracker')
  expect(doc).toContain('<text>chart</text>')
})
