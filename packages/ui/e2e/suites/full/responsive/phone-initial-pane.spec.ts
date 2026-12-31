import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test.describe.serial('§2 Responsive layout (phone/tablet)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Phone 390px: conversation, review history and return to the agent list', async () => {
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      const backButton = page.getByRole('button', { name: '戻る', exact: true })
      const agentNav = page.getByRole('navigation', { name: 'エージェント' })
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      const header = conversation.locator('header')
      const detailsButton = header.getByRole('button', { name: '詳細', exact: true })
      await expect(backButton).toBeVisible()
      await expect(conversation).toBeVisible()
      await expect(header.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(header).toContainText('稼働中')
      await expect(detailsButton).toBeVisible()
      await expect(agentNav).toHaveCount(0)

      await backButton.click()
      await expect(agentNav).toBeVisible()
      await expect(agentNav.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(agentNav.getByRole('button', { name: '設定', exact: true })).toBeVisible()
      await agentNav.getByRole('button', { name: 'レビュー', exact: true }).click()
      const list = page.getByRole('list', { name: 'レビュー一覧' })
      await expect(list).toBeVisible()
      await page.getByRole('button', { name: '絞り込み' }).click()
      await expect(page.getByRole('navigation', { name: 'レビューの絞り込み' })).toBeVisible()
      await page.goBack()
      await expect(list).toBeVisible()
      const filters = page.getByRole('button', { name: '絞り込み' })
      await filters.click()
      await expect(page.getByRole('button', { name: '閉じる', exact: true })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(filters).toBeFocused()
      await filters.click()
      await page.getByRole('button', { name: /^完了 / }).click()
      await expect(list).toBeVisible()
      await expect(page.getByRole('search')).toContainText('完了')
      const search = page.getByRole('searchbox', { name: 'レビューを検索' })
      await search.fill('kodama')
      await page.getByRole('button', { name: 'reviewerの詳細' }).click()
      const profile = page.getByRole('dialog', { name: 'reviewerの詳細' })
      await expect(profile).toBeVisible()
      await page.goBack()
      await expect(profile).toBeHidden()
      await expect(list).toBeVisible()
      await page.getByRole('button', { name: 'チャット', exact: true }).click()
      await expect(agentNav).toBeVisible()
      await page.goBack()
      await expect(search).toHaveValue('kodama')
      await expect(page.getByRole('search')).toContainText('完了')
      await page.goForward()
      await expect(agentNav).toBeVisible()
      const kodamaRow = agentNav.getByRole('link', { name: /Kodama/ }).first()
      await expect(kodamaRow).toBeVisible()
      await expect(kodamaRow).toHaveAttribute('aria-current', 'true')
      await kodamaRow.click()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: '戻る', exact: true })).toBeVisible()

      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
