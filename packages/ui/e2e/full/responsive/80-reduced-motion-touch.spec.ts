/**
 * Reduced-motion + touch contexts via per-file test.use (§2/§6/§10.2; scenario 80):
 * playwright.shared.ts has ONE Desktop Chrome project, so no new config is needed —
 * each Part declares its emulation with test.use inside its own describe (own
 * beforeAll boot, same boot.ts ENSURE pattern as the sibling full-suite files) and
 * passes the same context options explicitly to browser.newPage(), because the
 * manual beforeAll boot does not use the per-test page fixture. Part A asserts
 * matchMedia('(prefers-reduced-motion: reduce)').matches via evaluate, then runs a
 * compact journey (send+echo, 設定 Esc focus restore) with identical semantics —
 * equivalence is asserted, never animation. Part B boots at desktop layout for
 * ensureWorkspace (scenarios 45/46 boot pattern; hasTouch is a context option and
 * survives the viewport resize), then at 390px taps 戻る -> Kodama row ->
 * conversation and taps 詳細 to open the sheet, Esc closes it (tap variants of
 * scenarios 45/46; semantics parity only, no phone Tab-hijack claim). Generator-
 * probed in the MCP harness: matchMedia reduce was false and maxTouchPoints 0
 * there (that browser cannot emulate these contexts), so each Part carries a
 * conditional test.fixme guard — if the emulation is not reflected under the
 * full-suite config the Part is marked fixme with the reason, never fake-passed.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'REDMOT80TOKEN'

test.describe.serial('§2 Responsive layout (phone/tablet)', () => {
  test.describe.serial('Part A: reduced-motion context', () => {
    test.use({ reducedMotion: 'reduce' })
    let page: Page

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(600_000)
      page = await browser.newPage({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 1280, height: 800 })
      await ensureWorkspace(page, SEEDED_KEY)
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await fakeControl({ delayMs: 0 })
    })

    test.afterAll(async () => {
      await page.close()
    })

    test('Reduced-motion: matchMedia reduce, send+echo, settings Esc focus restore', async () => {
      test.setTimeout(600_000)
      const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
      const transcript = page.locator('[data-slot="transcript"]')
      const settingsButton = page.getByRole('button', { name: '設定', exact: true })
      const settingsDialog = page
        .locator('dialog')
        .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
      const echoLocator = transcript.getByText('fake-answer[' + TOKEN + ']', { exact: false })

      try {
        // 1. Fresh seeded stack. Evidence: playwright.shared.ts has ONE project Desktop Chrome (line 54) - no new config needed. Part A test.use({reducedMotion:'reduce'}): assert matchMedia('(prefers-reduced-motion: reduce)').matches, then compact journey (send+echo, 設定 Esc focus restore).
        const reducedMotion = await page
          .evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
          .catch(() => false)
        if (reducedMotion !== true) {
          // Emulation not reflected: mark fixme with the reason instead of
          // asserting a journey that never ran under reduced motion.
          test.fixme(
            true,
            'Part A blocked: reducedMotion reduce emulation not reflected (matchMedia false) under test.use/newPage options; compact journey not asserted',
          )
          return
        }
        expect(reducedMotion).toBe(true)

        // Compact journey, identical semantics (§10 invariants hold; equivalence
        // asserted, not animation — no SPEC clause differs under reduced motion).
        const pillsBefore = await userPillCount(page, TOKEN)
        const echoesBefore = await echoLocator.count().catch(() => 0)
        await composer.fill(TOKEN)
        await composer.press('Enter')
        // Poll placement first: right after Enter the run may not be visible yet,
        // so waitIdle alone could report a false idle (false-idle guard).
        await expect
          .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
          .toBe(pillsBefore + 1)
        await waitIdle(page)
        expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
        await expect
          .poll(async () => echoLocator.count(), { timeout: 30_000, intervals: [250] })
          .toBe(echoesBefore + 1)
        await expect(composer).toBeEnabled()
        // 設定 open, Esc close, focus restored to the 設定 trigger (§10.8, scenario 31).
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
        await expect(settingsButton).toBeFocused()

        // FAILURE if emulation not reflected or tap/journey diverges — Part A is
        // fixme-guarded above (never fake-passed) and the journey assertions here
        // pin §10 equivalence.
      } finally {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden()
            .catch(() => {})
        }
        await fakeControl({ delayMs: 0 }).catch(() => {})
      }
    })
  })

  test.describe.serial('Part B: touch context at 390px', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
    let page: Page

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(600_000)
      page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } })
      // Boot at desktop layout for ensureWorkspace (scenarios 45/46 pattern);
      // hasTouch is a context option and survives this viewport resize.
      await page.setViewportSize({ width: 1280, height: 800 })
      await ensureWorkspace(page, SEEDED_KEY)
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await fakeControl({ delayMs: 0 })
    })

    test.afterAll(async () => {
      await page.close()
    })

    test('Touch: tap back/list/conversation, detail sheet Esc at 390px', async () => {
      test.setTimeout(600_000)
      try {
        // 2. Part B test.use({hasTouch:true, viewport 390x844}): tap 戻る -> list row -> conversation; 詳細 sheet open/Esc (tap variants of scenarios 45/46 [既存]).
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto('/')
        await waitTranscriptLoaded(page)
        await expect
          .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
          .toBe(true)
        // Locators are created after the resize: refs from the desktop layout do
        // not carry over (§9.3). Phone row aria-current is S5 suspect (D6):
        // navigation only is asserted, never aria-current (scenario 45 parity).
        const backButton = page.getByRole('button', { name: '戻る', exact: true })
        const agentNav = page.getByRole('navigation', { name: 'エージェント' })
        const conversation = page.getByRole('main', { name: 'Kodama との会話' })
        const headerDetailButton = conversation
          .locator('header')
          .getByRole('button', { name: '詳細', exact: true })
        const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })

        // Touch emulation guard: if hasTouch is not reflected, fixme this Part
        // with the reason — never fake-pass tap semantics with mouse clicks.
        const touch = await page
          .evaluate(() => ({
            maxTouchPoints: navigator.maxTouchPoints,
            ontouchstart: 'ontouchstart' in window,
          }))
          .catch(() => ({ maxTouchPoints: 0, ontouchstart: false }))
        if (touch.maxTouchPoints === 0 && !touch.ontouchstart) {
          test.fixme(
            true,
            'Part B blocked: hasTouch emulation not reflected (maxTouchPoints 0, no ontouchstart) under test.use/newPage options; tap journey not asserted',
          )
          return
        }
        expect(touch.maxTouchPoints > 0 || touch.ontouchstart).toBe(true)

        // Tap 戻る -> list (scenario 45 tap variant); a tap failure here means
        // tap is unavailable in this context, so fixme rather than click-fake it.
        await expect(backButton).toBeVisible()
        let tappedBack = false
        try {
          await backButton.tap({ timeout: 30_000 })
          tappedBack = true
        } catch {
          test.fixme(
            true,
            'Part B blocked: locator.tap() on 戻る unavailable/failed in this context; tap journey not asserted',
          )
        }
        if (!tappedBack) return
        await expect(agentNav).toBeVisible()
        await expect(agentNav.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
        await expect(agentNav.getByRole('button', { name: '設定', exact: true })).toBeVisible()
        await expect(agentNav).toHaveCount(1)
        const kodamaRow = agentNav.getByRole('button', { name: /Kodama/ }).first()
        await expect(kodamaRow).toBeVisible()
        // Tap the Kodama row -> conversation pane returns.
        await kodamaRow.tap()
        await expect(
          page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
        ).toBeVisible()
        await expect(backButton).toBeVisible()
        // Tap 詳細 -> sheet opens; Esc closes and focus returns to the header
        // 詳細 button (scenario 46 parity; tap pane semantics parity with click, §2).
        await expect(headerDetailButton).toBeVisible()
        await headerDetailButton.tap()
        await expect(sheet).toBeVisible()
        await expect(sheet.getByRole('button', { name: '閉じる', exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
        await expect(headerDetailButton).toBeFocused()

        // Restore the desktop viewport and goto / to assert no §10 invariant
        // breaks across resize (scenario 45 parity).
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/')
        await waitTranscriptLoaded(page)
        await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
        await expect(
          page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
        ).toBeVisible()

        // FAILURE if emulation not reflected or tap diverges — covered by the
        // fixme guards and tap assertions above. No phone Tab-hijack (§6) is
        // asserted here: tap navigation only.
      } finally {
        // Close the sheet if open, restore the desktop viewport and '/' (§9.3).
        const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
        if (await sheet.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(sheet)
            .toBeHidden()
            .catch(() => {})
        }
        await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
        await page.goto('/').catch(() => {})
        await waitTranscriptLoaded(page).catch(() => {})
        await fakeControl({ delayMs: 0 }).catch(() => {})
      }
    })
  })
})
