import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test.describe.serial('§3 Empty state and §4 Agent list', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Agent list desktop structure, sections and aria-current', async () => {
    const nav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaRow = nav.getByRole('button', { name: /^メイン Kodama/ })
    const memoryRow = nav.getByRole('button', { name: /Memory agent/ })
    const main = page.getByRole('main')

    try {
      await expect(page.getByLabel(/にメッセージ/)).toBeVisible()
      await expect(kodamaRow).toBeVisible()
      await expect(kodamaRow).toContainText('稼働中')
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBe('true')
      await expect(memoryRow).toBeVisible()
      await expect(memoryRow.getAttribute('aria-current')).resolves.toBeNull()
      await expect(nav.getByRole('heading', { name: 'システム' })).toBeVisible()
      await expect(nav.getByRole('heading', { name: 'エージェント' })).toHaveCount(0)
      await expect(nav.getByText('dev', { exact: true })).toBeVisible()
      await expect(nav.getByRole('button', { name: '設定' })).toBeVisible()

      await memoryRow.click()
      await expect(main).toHaveAttribute('aria-label', 'Memory agent との会話')
      await expect.poll(async () => memoryRow.getAttribute('aria-current')).toBe('true')
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBeNull()
      await kodamaRow.click()
      await expect(main).toHaveAttribute('aria-label', 'Kodama との会話')
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBe('true')
      await expect.poll(async () => memoryRow.getAttribute('aria-current')).toBeNull()
      await waitTranscriptLoaded(page)

      expect(pageErrors).toEqual([])
    } finally {
      await kodamaRow.click().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
