import { expect, it } from 'vite-plus/test'
import { scannedPages } from './attachments.ts'

it('says which scanned pages the model cannot see', async () => {
  const content = await scannedPages('scan.pdf', async () => ({
    scans: [{ page: 1, png: 'png' }],
    unread: [2, 5],
    complete: false,
  }))
  expect(content).toHaveLength(2)
  const [note, image] = content
  expect(note).toMatchObject({ type: 'text' })
  const text = note?.type === 'text' ? note.text : ''
  expect(text).toContain('as images in this order: 1.')
  expect(text).toContain('could be shown: 2, 5.')
  expect(text).toContain('Later pages of "scan.pdf" were not included')
  expect(image).toEqual({ type: 'image', mimeType: 'image/png', data: 'png' })
})

it('says so when the pages could not be opened', async () => {
  const content = await scannedPages('scan.pdf', async () => {
    throw new Error('pdf_timeout')
  })
  expect(content).toEqual([
    { type: 'text', text: expect.stringContaining('could not be opened as images') },
  ])
})

it('adds nothing for a file whose pages all have text', async () => {
  expect(
    await scannedPages('typed.pdf', async () => ({ scans: [], unread: [], complete: true })),
  ).toEqual([])
})
