import { readFile } from 'node:fs/promises'
import { expect, test, type Request } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const UPLOADS = /\/api\/agents\/[^/]+\/files\?/
const isUpload = (request: Request) => UPLOADS.test(request.url())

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
    if (isUpload(request)) uploads++
  })
  await field.focus()
  await page.evaluate(() => navigator.clipboard.writeText('添付の仮文です'))
  await field.press('Control+v')
  await expect(field).toHaveValue('添付の仮文です')
  const picker = page.locator('[data-slot="composer"] input[type="file"]')
  const file = { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('ATTACHMENT_BODY') }
  await picker.setInputFiles(Array.from({ length: 5 }, () => file))
  await expect(page.getByRole('alert').filter({ hasText: '4件まで' })).toBeVisible()
  await picker.setInputFiles({ ...file, buffer: Buffer.alloc(10 * 1024 * 1024 + 1) })
  await expect(page.getByRole('alert').filter({ hasText: '10 MBを超えている' })).toBeVisible()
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

test('a reload after a partial upload lets the user reselect only the missing file', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const file = { name: 'again.txt', mimeType: 'text/plain', buffer: Buffer.from('second') }
  let uploads = 0
  await page.route(UPLOADS, (route) => (++uploads === 2 ? route.abort() : route.continue()))
  await field.fill('再選択して送る本文')
  await page
    .locator('[data-slot="composer"] input[type="file"]')
    .setInputFiles([{ ...file, name: 'first.txt' }, file])
  await field.press('Enter')
  const retry = page.getByRole('button', { name: '再送', exact: true })
  await expect(retry).toBeVisible()
  await page.reload()
  await waitTranscriptLoaded(page)
  const failed = page.getByRole('region', { name: '送信に失敗したメッセージ' })
  await expect(failed).toContainText('再選択して送る本文')
  await expect(failed).toContainText('again.txtを再選択してください')
  await expect(retry).toHaveCount(0)
  const pick = page.waitForEvent('filechooser')
  await failed.getByRole('button', { name: 'ファイルを再選択' }).click()
  await (await pick).setFiles(file)
  await retry.click()
  const user = page.locator('[data-role="user"]').filter({ hasText: '再選択して送る本文' })
  await expect(user).toContainText('first.txt')
  await expect(user).toContainText('again.txt')
  await waitIdle(page)
  expect(uploads).toBe(3)
})

test('Stop during upload withdraws the message and puts the attachment back in the draft', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  await page.route(UPLOADS, async (route) => {
    started.resolve()
    await release.promise
    await route.fulfill({ response: await route.fetch() })
    finished.resolve()
  })
  try {
    await fakeControl({ delayMs: 15000 })
    await field.fill('running before upload')
    await field.press('Enter')
    const stop = page.getByRole('button', { name: '停止', exact: true })
    await expect(stop).toBeVisible()
    let admissions = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/sendInput')) admissions++
    })
    await field.fill('withdraw during upload')
    await page.locator('[data-slot="composer"] input[type="file"]').setInputFiles({
      name: 'withdraw.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('withdraw'),
    })
    await field.press('Enter')
    await started.promise
    await stop.click()
    await expect(field).toHaveValue('withdraw during upload')
    await expect(page.getByRole('list', { name: '添付ファイル' })).toContainText('withdraw.txt')
    await waitIdle(page)
    release.resolve()
    await finished.promise
    await expect(field).toHaveValue('withdraw during upload')
    expect(admissions).toBe(0)
  } finally {
    release.resolve()
    await fakeControl({ delayMs: 0 })
  }
})

test('Stop withdraws an upload while the agent is idle', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const stop = page.getByRole('button', { name: '停止', exact: true })
  const release = Promise.withResolvers<void>()
  await page.route(UPLOADS, async (route) => {
    await release.promise
    await route.abort().catch(() => undefined)
  })
  let admissions = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/sendInput')) admissions++
  })
  try {
    await field.fill('withdraw while idle')
    await page.locator('[data-slot="composer"] input[type="file"]').setInputFiles({
      name: 'idle.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('idle'),
    })
    await expect(stop).toHaveCount(0)
    await field.press('Enter')
    const dropped = page.waitForEvent('requestfailed', isUpload)
    await stop.click()
    await dropped
    await expect(field).toHaveValue('withdraw while idle')
    await expect(page.getByRole('list', { name: '添付ファイル' })).toContainText('idle.txt')
    await expect(stop).toHaveCount(0)
    expect(admissions).toBe(0)
  } finally {
    release.resolve()
  }
})

test('files the agent made and files the user sent can be downloaded', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const save = async (role: 'button' | 'link', name: RegExp) => {
    const download = page.waitForEvent('download')
    await page.getByRole(role, { name }).last().click()
    const file = await download
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') }
  }
  await field.fill('[e2e:file] 月,売上')
  await page.locator('[data-slot="composer"] input[type="file"]').setInputFiles({
    name: '元データ.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('送った内容'),
  })
  await field.press('Enter')
  expect(await save('button', /集計 結果\.csv\s*をダウンロード/)).toEqual({
    name: '集計 結果.csv',
    text: '\uFEFF月,売上',
  })
  const sent = { name: '元データ.txt', text: '送った内容' }
  expect(await save('link', /元データ\.txt\s*をダウンロード/)).toEqual(sent)
  const links = page.getByRole('link', { name: /元データ\.txt/ })
  await page.route('**/files/*', (route) => route.fulfill({ status: 404 }), { times: 1 })
  await links.last().click()
  await expect(page.getByText('ファイルの保存期限が切れたか、削除されています。')).toBeVisible()
  await waitIdle(page)
  const count = await links.count()
  const href = await links.last().getAttribute('href')
  await field.fill(`[e2e:report-file] ${href?.split('/').at(-1)}`)
  await field.press('Enter')
  await expect(links).toHaveCount(count + 1)
  await expect(page.getByText('集計が終わりました').last()).toBeVisible()
  expect(await save('link', /元データ\.txt\s*をダウンロード/)).toEqual(sent)
  await waitIdle(page)
})

test('An attached PDF is read in the app, and a damaged one is explained', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const content = 'BT /F1 12 Tf 72 720 Td (Quarterly report) Tj ET'
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'trailer << /Size 6 /Root 1 0 R >>',
    '%%EOF',
  ].join('\n')
  const attachAndRead = async (name: string, body: string) => {
    await field.fill(`${name} を添付`)
    await page
      .locator('[data-slot="composer"] input[type="file"]')
      .setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(body) })
    await field.press('Enter')
    const link = page.getByRole('link', { name: new RegExp(`${name}\\s*をダウンロード`) })
    await expect(link).toBeVisible()
    await waitIdle(page)
    const href = await link.getAttribute('href')
    await field.fill(`[e2e:read-file] ${href?.split('/').at(-1)}`)
    await field.press('Enter')
    const row = page.locator('details').filter({ hasText: name }).last()
    await row.locator('summary').click()
    return row
  }
  await expect(await attachAndRead('report.pdf', pdf)).toContainText('Quarterly report')
  await waitIdle(page)
  await expect(await attachAndRead('damaged.pdf', '%PDF-damaged')).toContainText(
    'PDF を読み取れませんでした',
  )
  await waitIdle(page)
})

test('a phone photo is made smaller, uploaded as it is and shown to the model', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const photo = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(4032, 3024)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Missing canvas')
    const pixels = context.createImageData(4032, 3024)
    for (let at = 0; at < pixels.data.length; at += 65_536)
      crypto.getRandomValues(pixels.data.subarray(at, Math.min(at + 65_536, pixels.data.length)))
    for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = 255
    context.putImageData(pixels, 0, 0)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let at = 0; at < bytes.length; at += 8_192)
      text += String.fromCharCode(...bytes.subarray(at, at + 8_192))
    return btoa(text)
  })
  const buffer = Buffer.from(photo, 'base64')
  expect(buffer.length).toBeGreaterThan(4 * 1024 * 1024)
  const sent = page.waitForRequest(isUpload)
  await page
    .locator('[data-slot="composer"] input[type="file"]')
    .setInputFiles({ name: 'IMG_0001.jpeg', mimeType: 'image/jpeg', buffer })
  await page.getByLabel(/にメッセージ/).fill('この写真は何？')
  await page.getByLabel(/にメッセージ/).press('Enter')
  const { requestBodySize } = await (await sent).sizes()
  expect(requestBodySize).toBeLessThan(buffer.length / 2)
  await expect(page.locator('[data-role="user"]').filter({ hasText: 'この写真' })).toContainText(
    'IMG_0001.jpg',
  )
  await waitIdle(page)
  await expect
    .poll(async () => (await fakeState()).calls.at(-1)?.lastUserText)
    .toContain('IMG_0001.jpg')
})
