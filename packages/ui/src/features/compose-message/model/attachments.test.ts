import { expect, test, vi } from 'vite-plus/test'
import { attachmentError, checkPhotos } from './attachments.js'

const MB = 1024 * 1024
function draft(filename: string, type: string, size: number) {
  const file = new File([], filename, { type })
  return { filename, size, file }
}

test('accepts large photos, which are made smaller, but not other large files', () => {
  const photo = draft('IMG_0001.jpg', 'image/jpeg', 12 * MB)
  expect(attachmentError([photo, photo, photo, photo])).toBeUndefined()
  expect(attachmentError([draft('報告.pdf', 'application/pdf', 10 * MB)])).toBeUndefined()
  expect(attachmentError([draft('録画.mp4', 'video/mp4', 11 * MB)])).toBe(
    '「録画.mp4」は10 MBを超えているため添付できません。',
  )
  const report = draft('報告.pdf', 'application/pdf', 9 * MB)
  expect(attachmentError([report, report, report])).toContain('合計を20 MB以内')
})

test('takes an iPhone photo the browser cannot open out of the draft, and says why', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('unsupported')))
  const heic = new File(['x'], 'IMG_0001.HEIC')
  const note = new File(['x'], 'メモ.txt', { type: 'text/plain' })
  const refuse = vi.fn()
  await checkPhotos([heic, note], refuse)
  expect(refuse).toHaveBeenCalledExactlyOnceWith(
    new Set([heic]),
    expect.stringContaining('「IMG_0001.HEIC」は、このブラウザでは開けない形式'),
  )
  await checkPhotos([note], refuse)
  expect(refuse).toHaveBeenCalledOnce()
  vi.unstubAllGlobals()
})
