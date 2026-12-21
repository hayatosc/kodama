import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeState,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('file picker, clipboard, removal, and retry preserve attachments without uploading drafts', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const list = page.getByRole('list', { name: '添付ファイル' })
  const send = page.getByRole('button', { name: '送信', exact: true })
  let uploads = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/uploadAttachment')) uploads++
  })
  await field.focus()
  await page.evaluate(() => navigator.clipboard.writeText('添付の仮文です'))
  await field.press('Control+v')
  await expect(field).toHaveValue('添付の仮文です')
  const picker = page.locator('[data-slot="composer"] input[type="file"]')
  const file = { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('ATTACHMENT_BODY') }
  await picker.setInputFiles(Array.from({ length: 5 }, () => file))
  await expect(page.getByRole('alert').filter({ hasText: '4件まで' })).toBeVisible()
  await picker.setInputFiles({ ...file, buffer: Buffer.alloc(4 * 1024 * 1024 + 1) })
  await expect(page.getByRole('alert').filter({ hasText: '4 MB以内' })).toBeVisible()
  await expect(list).toHaveCount(0)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'ファイルを添付' }).click()
  const selected = await chooser
  await selected.setFiles([
    file,
    { name: 'remove.txt', mimeType: 'text/plain', buffer: Buffer.from('NOT_SENT') },
  ])
  await list.getByRole('button', { name: 'remove.txtを取り消す' }).click()
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 10
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    if (!png) throw new Error('Failed to encode PNG')
    const text = new Blob(['確認'], { type: 'text/plain' })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png, 'text/plain': text })])
  })
  await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(3, 5))
  await field.press('Control+v')
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await expect(list.locator('img')).toBeVisible()
  await expect(field).toHaveValue('添付の確認です')
  await expect(field).toHaveJSProperty('selectionStart', 5)
  expect(uploads).toBe(0)
  await page.route('**/sendInput', (route) => route.abort(), { times: 1 })
  await field.press('Enter')
  await expect(list).toHaveCount(0)
  const retry = page.getByRole('button', { name: '再送', exact: true })
  await expect(retry).toBeVisible()
  expect(uploads).toBe(2)
  await retry.click()
  const user = page.locator('[data-role="user"]').filter({ hasText: '添付の確認' })
  await expect(user).toContainText('note.txt')
  await expect(user).toContainText('.png')
  await expect(user).not.toContainText('artifactId')
  await expect
    .poll(async () =>
      (await fakeState()).calls.some(
        (call) =>
          call.lastUserText.includes('ATTACHMENT_BODY') &&
          call.lastUserText.includes('.png') &&
          !call.lastUserText.includes('NOT_SENT'),
      ),
    )
    .toBe(true)
  expect(uploads).toBe(2)
  await waitIdle(page)
  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(user).toContainText('note.txt')
  await expect(send).toBeDisabled()
  await page.evaluate(async () => {
    const [mixed] = await navigator.clipboard.read()
    if (!mixed) throw new Error('Missing clipboard image')
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': await mixed.getType('image/png') }),
    ])
  })
  await field.press('Control+v')
  await expect(field).toHaveValue('')
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.locator('[data-role="user"]').filter({ hasText: '.png' })).toHaveCount(2)
  await expect.poll(async () => (await fakeState()).calls.at(-1)?.lastUserText).toContain('.png')
  await waitIdle(page)
})
