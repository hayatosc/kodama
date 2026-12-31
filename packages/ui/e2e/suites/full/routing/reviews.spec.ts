import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitTranscriptLoaded } from '../../../support/boot.ts'

test('the chosen reviews stay after a reload and the chat is one step away', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await expect(page).toHaveURL(/\/agents\//)
  const chat = page.url()
  await page.getByRole('button', { name: 'レビュー', exact: true }).click()
  const done = page.getByRole('button', { name: /^完了/ })
  await expect(done).toHaveAttribute('aria-pressed', 'false')
  await done.click()
  await expect(done).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(done).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('レビューはまだありません')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(chat)
  await waitTranscriptLoaded(page)
})

test('reviews that cannot be read say so and load again', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  let down = true
  await page.route(/\/reviews(?:\?|$|\/)/, (route) =>
    down && route.request().resourceType() === 'fetch' ? route.abort() : route.continue(),
  )
  await page.getByRole('button', { name: 'レビュー', exact: true }).click()
  await expect(page.getByText('レビューを読み込めませんでした')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('reviews-failed.png') })
  await expect(page.getByRole('button', { name: 'チャット', exact: true })).toBeVisible()
  down = false
  await page.getByRole('button', { name: '再読み込み' }).click()
  await expect(page.getByText('レビューはまだありません')).toBeVisible()
})
