import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

test('created files survive reload and preview without executing or fetching untrusted content', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const html =
    '<style>h1{color:blue}</style><h1>売上</h1><script>document.body.remove()</script><img src="https://example.org/tracker"><a href="https://example.org/tracker">移動</a><meta http-equiv="refresh" content="0;url=https://example.org/tracker">'
  const requests: string[] = []
  await page.route('https://example.org/tracker', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  await field.fill(`[e2e:html]${html}`)
  await field.press('Enter')
  const card = page.getByRole('button', { name: /プレビュー：\s*report\.html/ })
  await expect(card).toBeVisible({ timeout: 30000 })
  await waitIdle(page)
  const dialog = page.getByRole('dialog', { name: 'report.html' })
  await expect(dialog).toHaveCount(0)
  await card.click()
  const frame = dialog.frameLocator('iframe')
  await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(0, 0, 255)')
  await expect(frame.locator('a[href], script, img[src]')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'コード', exact: true }).click()
  await expect(dialog.locator('pre')).toHaveText(html)
  await dialog.getByRole('button', { name: 'コピー' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(html)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'ダウンロード' }).click()
  expect((await download).suggestedFilename()).toBe('report.html')
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
  await field.fill('[e2e:markdown]# 分析結果\n\n![外部](https://example.org/tracker)')
  await field.press('Enter')
  const markdown = page.getByRole('button', { name: /プレビュー：\s*report\.md/ })
  await expect(markdown).toBeVisible({ timeout: 30000 })
  await waitIdle(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(card).toHaveCount(1)
  await markdown.click()
  const doc = page.getByRole('dialog', { name: 'report.md' })
  await expect(doc.getByRole('heading', { name: '分析結果' })).toBeVisible()
  await expect(doc).toHaveCSS('width', '390px')
  await doc.getByRole('button', { name: '閉じる' }).click()
  await expect(markdown).toBeFocused()
  await field.fill('[e2e:files]')
  await field.press('Enter')
  const pdf = page.getByRole('button', { name: /プレビュー：\s*report\.pdf/ })
  await expect(pdf).toBeVisible({ timeout: 30000 })
  await waitIdle(page)
  await expect(page.getByRole('button', { name: 'raw.binをダウンロード' })).toBeVisible()
  const svg = page.getByRole('button', { name: /プレビュー：\s*chart\.svg/ })
  await svg.scrollIntoViewIfNeeded()
  await expect(svg.locator('img')).toHaveJSProperty('naturalWidth', 768)
  const imageType = async (img: HTMLImageElement) =>
    (await fetch(img.src)).headers.get('content-type')
  expect(await svg.locator('img').evaluate(imageType)).toBe('image/png')
  await svg.click()
  const image = page.getByRole('dialog').getByRole('img')
  await expect(image).toHaveJSProperty('naturalWidth', 4096)
  await expect(image).toHaveJSProperty('naturalHeight', 3072)
  expect(await image.evaluate(imageType)).toBe('image/png')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /プレビュー：\s*data\.csv/ }).click()
  await expect(page.getByRole('cell', { name: 'A,B' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.reload()
  await waitTranscriptLoaded(page)
  const font = page.waitForResponse(
    (response) => response.url().includes('LiberationSans-Regular') && response.ok(),
  )
  await pdf.click()
  const pages = page.getByRole('region', { name: 'PDF' })
  const first = pages.getByRole('img', { name: '1 / 4 ページ' })
  const last = pages.getByRole('img', { name: '4 / 4 ページ' })
  await expect(first.locator('canvas')).toBeVisible()
  await font
  await expect(last.locator('canvas')).toHaveCount(0)
  await last.scrollIntoViewIfNeeded()
  await expect
    .poll(() =>
      last
        .locator('canvas')
        .evaluate(
          (canvas: HTMLCanvasElement) =>
            canvas.getContext('2d')?.getImageData(10, 10, 1, 1).data[1],
        ),
    )
    .toBeGreaterThan(100)
  await expect(first.locator('canvas')).toHaveCount(0)
  await page.getByRole('button', { name: '拡大', exact: true }).click()
  await expect(pages).toBeVisible()
  await page.keyboard.press('Escape')
  expect(requests).toEqual([])
})
