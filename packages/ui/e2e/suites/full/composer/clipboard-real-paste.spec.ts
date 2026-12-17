import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'PASTE14TOKEN'
const PAYLOAD =
  TOKEN +
  ' こんにちは世界 \u{1F600} ' +
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} \u{1F389} 日本語テスト'

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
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

  test('Clipboard-real paste branch audit for scenario 14', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const echoLocator = transcript.getByText('fake-answer[' + PAYLOAD + ']', { exact: false })

    try {
      const callsBefore = (await fakeState()).calls.length
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = await echoLocator.count().catch(() => 0)
      let branchDescription = ''
      let pasted = false
      try {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await composer.click()
        await page.evaluate((text: string) => navigator.clipboard.writeText(text), PAYLOAD)
        await page.keyboard.press('Control+V')
        await expect
          .poll(async () => composer.inputValue(), { timeout: 3_000, intervals: [250] })
          .toBe(PAYLOAD)
        pasted = true
      } catch (error) {
        pasted = false
        const reason = error instanceof Error ? error.name + ': ' + error.message : String(error)
        branchDescription =
          'branch-b keyboard.insertText fallback; branch-a denied (' +
          reason.slice(0, 200) +
          '); classification: fallback-verified (scenario 14 stays fallback-verified; 74 copy-success stays technique-dependent, D14)'
      }
      if (!pasted) {
        await composer.fill('')
        await composer.click()
        await page.keyboard.insertText(PAYLOAD)
      }
      await expect(composer).toHaveValue(PAYLOAD)
      if (pasted) {
        branchDescription =
          'branch-a real clipboard paste (grantPermissions + navigator.clipboard.writeText + Control+V); classification: real-paste-verified (scenario 14 upgraded)'
      }

      test.info().annotations.push({ type: 'clipboard-branch', description: branchDescription })

      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(pillsBefore + 1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      const pills = page.locator('[data-role="user"]').filter({ hasText: TOKEN })
      await expect(pills).toHaveCount(pillsBefore + 1)
      expect(await pills.nth(pillsBefore).textContent()).toBe('あなた:' + PAYLOAD)
      await expect
        .poll(async () => echoLocator.count(), { timeout: 30_000, intervals: [250] })
        .toBe(echoesBefore + 1)
      await expect(composer).toHaveValue('')
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const payloadCalls = newCalls.filter((c) => c.lastUserText === PAYLOAD)
      expect(payloadCalls).toHaveLength(1)
      expect(payloadCalls[0]?.status).toBe('completed')
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
