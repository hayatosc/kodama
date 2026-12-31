import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitTranscriptLoaded } from '../../../support/boot.ts'
import { storeReviews } from '../../../support/reviews.ts'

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

test('the reviews page stays clear of display cutouts', async ({ browser }) => {
  const phone = await browser.newPage({
    viewport: { width: 812, height: 375 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const device = await phone.context().newCDPSession(phone)
    await device.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { left: 44, right: 44, top: 0, bottom: 21 },
    })
    await phone.goto('/reviews')
    await expect(phone.getByText('レビューはまだありません')).toBeVisible()
    const left = await phone.getByRole('button', { name: '絞り込み' }).boundingBox()
    const right = await phone.getByRole('button', { name: 'reviewer の詳細' }).boundingBox()
    expect(left?.x).toBeGreaterThanOrEqual(44)
    expect((right?.x ?? 812) + (right?.width ?? 0)).toBeLessThanOrEqual(812 - 44)
    await phone.screenshot({ path: test.info().outputPath('reviews-sideways.png') })
  } finally {
    await phone.close()
  }
})

test('a reviewer without a usable model says so and takes another', async ({ browser }) => {
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    await phone.goto('/reviews')
    const notice = phone.getByText('は現在選べません')
    await expect(notice).toBeVisible()
    await phone.screenshot({ path: test.info().outputPath('reviews-model.png') })
    await phone.getByRole('button', { name: 'モデルを変更' }).click()
    await phone
      .getByRole('option', { name: /openai/i })
      .first()
      .click()
    await expect(notice).toHaveCount(0)
    await phone.reload()
    await expect(phone.getByText('レビューはまだありません')).toBeVisible()
    await expect(notice).toHaveCount(0)
  } finally {
    await phone.close()
  }
})

test('an open review survives a reload and 戻る leads back to the same list', async ({ page }) => {
  using _reviews = storeReviews([
    {
      repo: 'team/mobile',
      number: 12,
      title: '通知の既読状態を端末間で同期',
      findings: [
        {
          id: 'a',
          severity: 'high',
          path: 'src/read.ts',
          line: 4,
          state: 'open',
          message: '`readAt` が上書きされる\n古い時刻で上書きされます。',
        },
      ],
    },
    { repo: 'team/docs', number: 7, title: '手順に移行例を追加', findings: [] },
  ])
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await page.getByRole('button', { name: 'レビュー', exact: true }).click()
  const list = page.getByRole('list', { name: 'レビュー一覧' })
  const filters = page.getByRole('navigation', { name: 'レビューの絞り込み' })
  await filters.getByRole('button', { name: /^team\/mobile/ }).click()
  const row = list.getByRole('button', { name: /team\/mobile #12/ })
  await row.click()
  const finding = page.getByText('古い時刻で上書きされます。')
  await expect(finding).toBeVisible()
  await expect(page.getByRole('button', { name: 'レビュー一覧に戻る' })).toBeFocused()

  await page.reload()
  await expect(finding).toBeVisible()
  await page.getByRole('button', { name: 'レビュー一覧に戻る' }).click()
  await expect(row).toBeVisible()
  await expect(page.getByRole('heading', { name: 'team/mobile', exact: true })).toBeVisible()

  await row.click()
  await expect(finding).toBeVisible()
  await page.goBack()
  await expect(row).toBeVisible()
  await expect(row).toBeFocused()

  await page.getByRole('button', { name: 'チャット', exact: true }).click()
  await waitTranscriptLoaded(page)
  await page.getByRole('button', { name: 'レビュー', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'team/mobile', exact: true })).toBeVisible()

  await filters.getByRole('button', { name: /^すべてのリポジトリ/ }).click()
  await filters.getByRole('button', { name: /^完了/ }).click()
  await expect(list.getByRole('button', { name: /team\/docs #7/ })).toBeVisible()
  await expect(row).toBeHidden()
})

test('a review updated before it is opened loads its new findings by itself', async ({ page }) => {
  const review = (message: string) => ({
    repo: 'team/mobile',
    number: 12,
    title: '通知の既読状態を端末間で同期',
    findings: [
      {
        id: 'a',
        severity: 'low' as const,
        path: 'src/read.ts',
        line: 4,
        state: 'open' as const,
        message,
      },
    ],
  })
  using _old = storeReviews([review('古い指摘')])
  await page.goto('/reviews')
  const row = page.getByRole('button', { name: /team\/mobile #12/ })
  await expect(row).toBeVisible()
  using _new = storeReviews([review('新しい指摘')])
  await row.click()
  await expect(page.getByText('新しい指摘')).toBeVisible()

  let down = true
  await page.route(/reviewFindings/, (route) => (down ? route.abort() : route.continue()))
  await page.reload()
  await expect(page.getByText('指摘を読み込めませんでした')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('findings-failed.png') })
  down = false
  await page.getByRole('button', { name: '再読み込み' }).click()
  await expect(page.getByText('新しい指摘')).toBeVisible()
})
