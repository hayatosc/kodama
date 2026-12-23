import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { samplePdf } from '../../testing/pdf.ts'
import { MAX_PAGE_CHARACTERS, MAX_PDF_PAGES, createPdfReader } from './read.ts'

const pdfText = createPdfReader(env.CODE_LOADER, 'reader')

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

it('tells a damaged file from an isolate that died while reading', async () => {
  await expect(pdfText(new TextEncoder().encode('%PDF-broken'), 1000)).rejects.toThrow(
    'unreadable_pdf',
  )
  const dying = createPdfReader(
    {
      get: () =>
        env.CODE_LOADER.load({
          mainModule: 'main.js',
          modules: { 'main.js': "export default { fetch() { throw new Error('memory') } }" },
          compatibilityDate: '2026-10-01',
        }),
    },
    'dying',
  )
  await expect(dying(samplePdf(['Text']), 1000)).rejects.toThrow('pdf_timeout')
  expect((await pdfText(samplePdf(['Still works']), 1000)).text).toBe('[p. 1]\nStill works\n\n')
})
