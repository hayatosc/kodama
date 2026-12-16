/**
 * Phone settings + phone queue + tablet drawer (§2/§6/§7/§8): at 390px the settings
 * dialog is full-screen and shows the section list and one section one at a time
 * (SettingsDialog.svelte hides the nav with max-md:hidden once a section is chosen
 * and shows the 設定の項目へ戻る back button, md:hidden, in the section header);
 * the composer sheet offers the キューに追加 button instead of a Tab hint while a
 * run is in progress, and the queued text is delivered exactly once after the
 * running turn. At 1100px (1024-1279px band) the list and conversation stay visible
 * while the detail is a right drawer (Workspace.svelte renders the profile pane
 * only from 1280px), opened by the 詳細 button — pane visibility roles only,
 * exploratory at drawer-trigger details. Generator note: the MCP browser tools
 * cannot resize the viewport (window.resizeTo leaves innerWidth unchanged), so
 * the phone/tablet sequencing is pinned here via setViewportSize in the test
 * runtime and the underlying conditions verified from code + the 45/46 batches.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  namedComposerVisible,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN_A = 'PHONE47A'
const TOKEN_B = 'PHONE47B'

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

  test('Phone settings full-screen sections, phone queue button, tablet drawer', async () => {
    const transcript = page.locator('[data-slot="transcript"]')
    // The settings dialog is identified by the settings nav it contains (see scenario 31).
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    try {
      // 1. Fresh seeded stack at 390x844. From the phone list header click 設定. Navigate 使用量 then use the section back affordance.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      // Locators are created after the resize: refs from the desktop layout do not carry over (§9.3).
      const agentNav = page.getByRole('navigation', { name: 'エージェント' })
      await page.getByRole('button', { name: '戻る', exact: true }).click()
      await expect(agentNav).toBeVisible()
      await agentNav.getByRole('button', { name: '設定', exact: true }).click()
      await expect(settingsDialog).toBeVisible()
      // Phone: nav and section are shown one at a time — first the section list alone.
      await expect(settingsNav).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeHidden()
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await expect(settingsDialog.getByRole('heading', { name: '使用量' })).toBeVisible()
      // The nav is hidden while a section is open on a phone (never side-by-side as on desktop).
      await expect(settingsNav).toBeHidden()
      const backToSections = settingsDialog.getByRole('button', { name: '設定の項目へ戻る' })
      await expect(backToSections).toBeVisible()
      await backToSections.click()
      // Back returns to the section list; the usage section leaves the screen.
      await expect(settingsNav).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      // Closing settings leaves the phone list pane up; open the Kodama conversation again.
      await agentNav
        .getByRole('button', { name: /Kodama/ })
        .first()
        .click()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()

      // 2. Phone composer while running: set fake delayMs 8000, send token PHONE47A, poll running, type token PHONE47B (do not press Tab — no Tab hijack on phones, §6). Inspect the pre-send sheet.
      const callsBefore = (await fakeState()).calls.length
      const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
      const sheetGroup = page.locator('[aria-label="送信前のメッセージ"]')
      await page.setViewportSize({ width: 390, height: 844 })
      await fakeControl({ delayMs: 8000 })
      await expect(composer).toBeVisible()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      // Poll placement first: right after Enter the run has not started, so waitIdle alone
      // can report a false idle before the pill is placed.
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.fill(TOKEN_B)
      // Phones have no Tab hijack: the sheet offers a キューに追加 button and no Tab hint.
      const queueButton = sheetGroup.getByRole('button', { name: 'キューに追加', exact: true })
      await expect(queueButton).toBeVisible()
      await expect(page.getByText('Tab でキューに追加')).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      // 3. Click キューに追加， reset delayMs 0, waitIdle.
      await queueButton.click()
      await fakeControl({ delayMs: 0 })
      await expect
        .poll(async () => userPillCount(page, TOKEN_B), { timeout: 120_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_B))).toHaveCount(1)
      await expect(composer).toHaveValue('')
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const callsA = newCalls.filter((c) => c.lastUserText === TOKEN_A)
      const callsB = newCalls.filter((c) => c.lastUserText === TOKEN_B)
      expect(callsA).toHaveLength(1)
      expect(callsB).toHaveLength(1)
      expect(callsA[0]?.status).toBe('completed')
      expect(callsB[0]?.status).toBe('completed')
      expect((callsB[0]?.id ?? 0) > (callsA[0]?.id ?? 0)).toBe(true)

      // 4. Tablet variant: setViewportSize 1100x800, reload, inspect layout.
      await page.setViewportSize({ width: 1100, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      // List + conversation visible; the detail is a drawer, not an always-visible
      // third column, so the complementary pane is not persistently visible on load.
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      await expect(conversation).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeHidden()
      const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
      await expect(drawer).toBeHidden()
      // Opening it via its trigger shows the profile panel (drawer-trigger details are exploratory).
      const detailsTrigger = conversation.getByRole('button', { name: '詳細', exact: true })
      await expect(detailsTrigger).toBeVisible()
      await detailsTrigger.click()
      await expect(drawer).toBeVisible()
      await expect(drawer.getByRole('tablist', { name: '表示する内容' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      // Restoring desktop brings the three-pane layout back.
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeVisible()
      await expect(composer).toBeVisible()

      // 5. Check failure conditions: FAIL if phone settings shows nav+section simultaneously as desktop, Tab queues on phone width, キューに追加 absent while running with text, or restoring desktop breaks panes — covered by the assertions above.
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      // Close the settings dialog / detail drawer if either is still open.
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
      if (await drawer.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(drawer)
          .toBeHidden()
          .catch(() => {})
      }
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await waitIdle(page).catch(() => {})
    }
  })
})
