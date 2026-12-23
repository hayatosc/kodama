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
  expect(requests).toEqual([])
})
