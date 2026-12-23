import { expect, it } from 'vite-plus/test'
import { samplePdf } from '../testing/pdf.ts'
import { MAX_PAGE_CHARACTERS, MAX_PDF_PAGES, pdfText } from './pdf.ts'

it('counts pages without text toward the page limit', async () => {
  const blank = Array.from({ length: MAX_PDF_PAGES + 1 }, () => '')
  const { text, complete } = await pdfText(samplePdf(['First', ...blank]), 1000)
  expect(complete).toBe(true)
  expect(text).toContain(`[Pages after ${MAX_PDF_PAGES} of ${MAX_PDF_PAGES + 2} were not read]`)
})

it('cuts a page with too much text and still reads the next one', async () => {
  const { text } = await pdfText(
    samplePdf(['x'.repeat(MAX_PAGE_CHARACTERS + 10_000), 'Next page']),
    Number.MAX_SAFE_INTEGER,
  )
  expect(text).toContain('[The rest of this page was not read]')
  expect(text).toContain('[p. 2]\nNext page')
  expect(text.length).toBeLessThan(MAX_PAGE_CHARACTERS + 200)
})

it('stops when the caller gives up', async () => {
  const controller = new AbortController()
  const reading = pdfText(
    samplePdf(Array.from({ length: 500 }, () => 'Some text')),
    Number.MAX_SAFE_INTEGER,
    controller.signal,
  )
  setTimeout(() => controller.abort(new Error('stopped')), 5)
  await expect(reading).rejects.toThrow('stopped')
})
