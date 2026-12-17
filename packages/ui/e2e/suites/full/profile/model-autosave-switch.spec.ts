import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'MODEL25TOKEN'

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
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

  test('Provider/model autosave switch inside openai and restore', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: '詳細',
    })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const providerButton = panel.getByRole('button', { name: /^プロバイダー / })
    const composer = page.getByLabel(/にメッセージ/)
    const transcript = page.locator('[data-slot="transcript"]')
    const closeToasts = async (): Promise<void> => {
      const closers = page.getByRole('button', { name: '通知を閉じる' })
      for (let i = 0; i < 10; i++) {
        if ((await closers.count().catch(() => 0)) === 0) break
        await closers
          .first()
          .click()
          .catch(() => {})
      }
    }
    const currentModelText = async (): Promise<string> =>
      (await modelButton.textContent().catch(() => '')) ?? ''
    const selectModel = async (model: string): Promise<void> => {
      await closeToasts()
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      await page
        .getByRole('option', {
          name: new RegExp('^' + model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(（選択中）)?$'),
        })
        .click()
      await expect
        .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
        .toContain(model)
    }
    const expectAppliedParity = async (): Promise<void> => {
      await closeToasts()
      await page.getByRole('button', { name: '設定' }).first().click()
      const kodamaRow = page
        .getByRole('region', { name: 'エージェント一覧' })
        .getByRole('row')
        .filter({ hasText: 'assistant' })
      const settingsCell = kodamaRow.getByRole('cell').nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await settingsCell.textContent().catch(() => '')) ?? '').trim()
            const match = /^(\d+) \/ (\d+)$/.exec(text)
            return match !== null && match[1] === match[2] ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await page.keyboard.press('Escape')
    }

    try {
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(providerButton).toHaveText(/openai/)
      await expect(panel.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
      await selectModel('GPT-5.1')
      await expect(page.getByRole('button', { name: 'モデル GPT-5.1', exact: true })).toBeVisible()
      await expectAppliedParity()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect
        .poll(async () => transcript.getByText('fake-answer[' + TOKEN + ']').count(), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)

      await selectModel('GPT-6 Luna')
      await expect(
        page.getByRole('button', { name: 'モデル GPT-6 Luna', exact: true }),
      ).toBeVisible()
      await expectAppliedParity()

      await expect(providerButton).toHaveText(/openai/)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      if (!(await currentModelText()).includes('GPT-6 Luna')) {
        await page.keyboard.press('Escape').catch(() => {})
        await selectModel('GPT-6 Luna').catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
