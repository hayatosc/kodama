import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_A = 'PAUSE20A'
const TOKEN_B = 'PAUSE20B'
const TOKEN_C = 'PAUSE20C'

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Running-pause aborts in-flight call and withdraws queue; resume recovers', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const queueGroup = page.locator('[aria-label="送信前のメッセージ"]')
    const settingsButton = page.getByRole('button', { name: '設定' }).first()
    try {
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ delayMs: 8000 })
      await composer.click()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.fill(TOKEN_B)
      await composer.press('Tab')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText(TOKEN_B)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      await settingsButton.click()
      await page.getByRole('button', { name: '一時停止', exact: true }).first().click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog).toContainText('Kodama を一時停止しますか？')
      await expect(dialog).toContainText(
        '実行中の処理を止め、待機中の入力を取り下げます。再開しても、取り下げた入力は元に戻りません。',
      )
      await dialog.getByRole('button', { name: '一時停止', exact: true }).click()
      await expect(page.getByText('Kodama を一時停止しました')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()

      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_A)),
      ).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      const callsAfterPause = (await fakeState()).calls.slice(callsBefore)
      expect(callsAfterPause.some((c) => c.lastUserText === TOKEN_B)).toBe(false)
      expect(callsAfterPause.some((c) => c.userTexts.some((t) => t.includes(TOKEN_B)))).toBe(false)
      const callA = callsAfterPause.find((c) => c.lastUserText === TOKEN_A)
      expect(callA?.aborted).toBe(true)
      expect(callA?.status).toBe('aborted')
      await expect(queueGroup.filter({ hasText: TOKEN_B })).toHaveCount(0)

      await fakeControl({ delayMs: 0 })
      await settingsButton.click()
      await page.getByRole('button', { name: '再開', exact: true }).first().click()
      await expect(page.getByText('Kodama を再開しました')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(composer).toBeEnabled()
      await composer.fill(TOKEN_C)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_C), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_C)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_C)),
      ).toHaveCount(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      await expect(queueGroup.filter({ hasText: TOKEN_B })).toHaveCount(0)
      const callsAfterC = (await fakeState()).calls.slice(callsBefore)
      expect(callsAfterC.some((c) => c.lastUserText === TOKEN_B)).toBe(false)
      expect(callsAfterC.some((c) => c.userTexts.some((t) => t.includes(TOKEN_B)))).toBe(false)
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      const paused = await page
        .getByText('一時停止中のため送信できません')
        .isVisible()
        .catch(() => false)
      if (paused) {
        await settingsButton.click().catch(() => {})
        await page
          .getByRole('button', { name: '再開', exact: true })
          .first()
          .click()
          .catch(() => {})
        await page.keyboard.press('Escape').catch(() => {})
      }
      await waitIdle(page).catch(() => {})
    }
  })
})
