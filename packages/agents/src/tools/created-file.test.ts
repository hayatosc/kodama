import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { sampleDocument, sampleSlides, sampleWorkbook } from '../testing/office.ts'
import { assertOpens } from './created-file.ts'
import { createOfficeReader } from './office/read.ts'

const office = createOfficeReader(env.CODE_LOADER, 'created-file')
const text = new TextEncoder().encode('expense report')
const paragraph = sampleDocument('<w:p><w:r><w:t>report</w:t></w:r></w:p>')
const cells = sampleWorkbook('<row r="1"><c r="A1"><v>1</v></c></row>')

it.each([
  ['report.docx', paragraph],
  ['SALES.XLSX', cells],
  ['plan.pptx', sampleSlides()],
  ['report.pdf', new TextEncoder().encode('%PDF-1.7')],
  ['notes.txt', text],
])('accepts %s', async (filename, bytes) => {
  await expect(assertOpens({ filename, bytes }, office)).resolves.toBeUndefined()
})

it.each([
  ['report.docx', text, 'is not a Word document'],
  ['report.docx', cells, 'is not a Word document'],
  ['report.docx', paragraph.slice(0, 100), 'is damaged'],
  ['report.docx', sampleDocument('<w:p><text>report</text></w:p>'), 'without any text'],
  [
    'sales.xlsx',
    sampleWorkbook('<row r="1"><c r="A1"><v>NaN</v></c><c r="B1"><v>2</v></c></row>'),
    'a cell with NaN',
  ],
  ['sales.xls', text, 'Create a .xlsx file'],
  ['report.pdf', text, 'is not a PDF'],
])('refuses %s that would not open as expected', async (filename, bytes, reason) => {
  await expect(assertOpens({ filename, bytes }, office)).rejects.toThrow(reason)
})
