import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { inflateSync } from 'node:zlib'
import { namedFontPdf, samplePdf, scannedPdf } from '../../testing/pdf.ts'
import {
  MAX_PAGE_CHARACTERS,
  MAX_PDF_PAGES,
  MAX_SCANS,
  createPdfReader,
  createScanReader,
} from './read.ts'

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

it('reads Japanese in a font that the file only names', async () => {
  const { text } = await pdfText(namedFontPdf('90bf8b818f91'), 1000)
  expect(text).toBe('[p. 1]\n請求書\n\n')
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

const readScans = createScanReader(env.CODE_LOADER, 'reader')

function pixels(png: string) {
  const file = Buffer.from(png, 'base64')
  const [width, height] = [file.readUInt32BE(16), file.readUInt32BE(20)]
  const rows = inflateSync(file.subarray(41, 41 + file.readUInt32BE(33)))
  const at = (x: number, y: number) => {
    const start = y * (width * 3 + 1) + 1 + x * 3
    return rows.subarray(start, start + 3).toString('hex')
  }
  return { size: [width, height], at }
}

it('draws only the pages without text, turned the way the reader sees them', async () => {
  const { scans, complete } = await readScans(
    scannedPdf([
      { color: 'ff0000' },
      { color: '00ff00', text: 'Has text' },
      { color: '0000ff', rotate: 90 },
    ]),
  )
  expect(complete).toBe(true)
  expect(scans.map(({ page }) => page)).toEqual([1, 3])
  const [upright, turned] = scans.map(({ png }) => pixels(png))
  expect(upright?.size).toEqual([4, 2])
  expect([upright?.at(0, 0), upright?.at(3, 0)]).toEqual(['ff0000', 'ffffff'])
  expect(turned?.size).toEqual([2, 4])
  expect([turned?.at(0, 0), turned?.at(0, 3)]).toEqual(['0000ff', 'ffffff'])
})

it('names the pages it could neither read nor draw', async () => {
  const { scans, unread, complete } = await readScans(
    scannedPdf([{ color: 'ff0000' }, { color: '00ff00', side: 4_000 }]),
  )
  expect(scans.map(({ page }) => page)).toEqual([1])
  expect(unread).toEqual([2])
  expect(complete).toBe(true)
})

it('says when it left scanned pages out', async () => {
  const many = Array.from({ length: MAX_SCANS + 1 }, () => ({ color: '112233' }))
  const { scans, complete } = await readScans(scannedPdf(many))
  expect(scans).toHaveLength(MAX_SCANS)
  expect(complete).toBe(false)
})
