import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const REFUSAL = 'このエージェントにはメッセージを送信できません'

test.describe.serial('§3 Empty state and §4 Agent list', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Dedicated agent conversation is readable but refuses sending', async () => {
    const nav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaRow = nav.getByRole('link', { name: /^メイン Kodama/ })
    const memoryRow = nav.getByRole('link', { name: /メモ鳥/ })
    const main = page.getByRole('main', { name: 'メモ鳥 との会話' })
    const refusalBox = page.getByRole('textbox', { name: 'メモ鳥にメッセージ' })
    const preSendGroup = page.getByRole('group', { name: '送信前のメッセージ' })

    try {
      await memoryRow.click()
      await expect(main).toBeVisible()
      await expect(main.getByRole('region', { name: '会話履歴' })).toBeAttached()
      await expect(page.locator('[data-slot="transcript"]')).toHaveAttribute('data-loaded', 'true')
      const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
      await expect(panel.getByRole('button', { name: /^プロバイダー / })).toBeEnabled()
      await expect(panel.getByRole('button', { name: /^モデル / })).toBeEnabled()
      await expect(panel.getByRole('tablist')).toHaveCount(0)
      await expect(refusalBox).toBeDisabled()
      await expect(refusalBox).toHaveAccessibleDescription(REFUSAL)
      await expect(preSendGroup.getByRole('status')).toHaveText(REFUSAL)
      await expect(main.getByRole('button', { name: '送信' })).toBeDisabled()

      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await kodamaRow.click().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
