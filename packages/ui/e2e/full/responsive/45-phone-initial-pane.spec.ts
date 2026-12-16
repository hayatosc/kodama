/**
 * Phone layout at 390px (§2): a fresh load lands on the conversation pane (戻る button,
 * display name, status word and 詳細 button in the header) with the agent-list nav absent
 * from the DOM, not merely hidden; 戻る shows the phone list (Kodama heading, 設定 button,
 * rows as buttons) and choosing the Kodama row returns to the conversation composer.
 * The phone list row for the open conversation carries aria-current (D6 fixed).
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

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

  test('Phone 390px: initial conversation pane, 戻る to list, row returns', async () => {
    try {
      // 1. Fresh seeded stack. setViewportSize 390x844, then goto / (fresh load at phone width). Poll named composer/transcript.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      // Locators are created after the resize: refs from the desktop layout do not carry over (§9.3).
      const backButton = page.getByRole('button', { name: '戻る', exact: true })
      const agentNav = page.getByRole('navigation', { name: 'エージェント' })
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      // Scoped to the conversation pane: the always-mounted settings dialog carries its own
      // <header>, so a bare page.locator('header') would match several elements.
      const header = conversation.locator('header')
      const detailsButton = header.getByRole('button', { name: '詳細', exact: true })
      await expect(backButton).toBeVisible()
      await expect(conversation).toBeVisible()
      await expect(header.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(header).toContainText('稼働中')
      await expect(detailsButton).toBeVisible()
      // The list nav is absent from the DOM on the initial conversation pane, not hidden (§2).
      await expect(agentNav).toHaveCount(0)

      // 2. Click 戻る, inspect list; click the Kodama row.
      await backButton.click()
      await expect(agentNav).toBeVisible()
      await expect(agentNav.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(agentNav.getByRole('button', { name: '設定', exact: true })).toBeVisible()
      const kodamaRow = agentNav.getByRole('button', { name: /Kodama/ }).first()
      await expect(kodamaRow).toBeVisible()
      // D6 fixed: the phone list marks the open conversation's row aria-current too.
      await expect(kodamaRow).toHaveAttribute('aria-current', 'true')
      await kodamaRow.click()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: '戻る', exact: true })).toBeVisible()

      // 3. Restore viewport 1280x800 and goto / in finally — repeated here to assert the desktop layout returns.
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()

      // 4. Check failure conditions: phone fresh load landing on the list, nav present in the DOM on
      // the initial conversation pane, 戻る missing, or a row tap not opening the conversation —
      // covered by the assertions above.
    } finally {
      // Always restore the desktop viewport and a clean workspace root (§9.3).
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
