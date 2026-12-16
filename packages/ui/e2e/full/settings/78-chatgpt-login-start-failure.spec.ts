/**
 * ChatGPT login start-failure toast + retry (§8.2; scenario 41 owns gating/cancel,
 * real OAuth completion out of scope): a SINGLE-USE route abort on the
 * subscription-login start request makes SubscriptionLogin begin() fail, surfacing
 * the settings-scoped destructive toast 'ログインを開始できませんでした' (title
 * only) while the ChatGPT card and the credentials table stay unchanged. The
 * endpoint was confirmed in-session from recorded requests as a pathname ending
 * '/startSubscriptionLogin' (/_app/remote/<instance>/startSubscriptionLogin), so
 * matching is by pathname suffix, never the volatile instance id. The route is
 * unrouted before the retry click (and always in finally); the retry reaches the
 * pending steps, is cancelled without ever submitting a callback URL, and the
 * hit count stays exactly 1. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const LOOPBACK_PLACEHOLDER = 'http://127.0.0.1:1455/auth/callback?code=…'
const START_FAILURE_TOAST = 'ログインを開始できませんでした'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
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

  test('ChatGPT login start-failure toast (single-use abort) + retry', async () => {
    test.setTimeout(600_000)
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    // Scope every ChatGPT-card control to its article: キャンセル also exists in the
    // hidden revoke alertdialog inside the credentials row (scenario 41 parity).
    const chatgptCard = settingsDialog.locator('article').filter({ hasText: 'ChatGPT でログイン' })
    const loginButton = chatgptCard.getByRole('button', { name: 'ログイン', exact: true })
    const openButton = chatgptCard.getByRole('button', { name: 'ChatGPT を開く', exact: true })
    const callbackInput = chatgptCard.getByRole('textbox', {
      name: 'サインイン後にリダイレクトされたページの URL',
      exact: true,
    })
    const submitButton = chatgptCard.getByRole('button', {
      name: 'ログインして置き換える',
      exact: true,
    })
    const cancelButton = chatgptCard.getByRole('button', { name: 'キャンセル', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    // Settings-scoped toaster: repeated identical toasts use .first().
    const failureToast = settingsDialog.getByText(START_FAILURE_TOAST, { exact: true }).first()

    // Single-use abort for pathname ending '/startSubscriptionLogin' (endpoint
    // confirmed in-session from recorded requests). Both branches are
    // catch-guarded so a torn-down route can never wedge the page.
    let hits = 0
    let routeArmed = false
    const startLoginPredicate = (url: URL): boolean =>
      url.pathname.endsWith('/startSubscriptionLogin')
    const startLoginHandler = async (route: Route): Promise<void> => {
      hits += 1
      if (hits === 1) {
        await route.abort().catch(() => {})
      } else {
        await route.continue().catch(() => {})
      }
    }

    const expectCardResetAndTableUnchanged = async (rowTextBefore: string): Promise<void> => {
      await expect(loginButton).toBeVisible()
      await expect(chatgptCard.getByRole('button', { name: 'ログイン', exact: true })).toHaveCount(
        1,
      )
      await expect(openButton).toHaveCount(0)
      await expect(callbackInput).toHaveCount(0)
      await expect(submitButton).toHaveCount(0)
      await expect(cancelButton).toHaveCount(0)
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      expect((await openaiRow.textContent())?.trim()).toBe(rowTextBefore)
      await expect(openaiRow).toContainText('有効')
    }

    try {
      // 1. Fresh seeded stack (scenario 41 owns gating/cancel [既存]). 設定 > 認証情報. Arm SINGLE-USE abort for pathname ending '/startSubscriptionLogin' (generator confirms endpoint; handlers catch-guarded, unroute after 1 hit + finally). Click ログイン on ChatGPT card.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      const rowTextBefore = (await openaiRow.textContent())?.trim()
      if (!rowTextBefore) throw new Error('seeded openai row text was empty')
      await expect(chatgptCard.getByRole('heading', { name: 'ChatGPT でログイン' })).toBeVisible()
      await expect(loginButton).toBeVisible()

      await page.route(startLoginPredicate, startLoginHandler)
      routeArmed = true
      await loginButton.click()
      // Settings toaster destructive toast (title only; description is
      // failure-derived) from the SubscriptionLogin begin() catch (§8.2).
      await expect
        .poll(async () => failureToast.count(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
      await expect(failureToast).toBeVisible()
      await expect.poll(async () => hits, { timeout: 30_000, intervals: [250] }).toBe(1)
      // Card unchanged: single ログイン, no pending steps; table row preserved.
      await expectCardResetAndTableUnchanged(rowTextBefore)

      // 2. Unroute, click ログイン again -> pending steps; キャンセル; Esc close. Assert route hit count == 1 in finally teardown.
      await page.unroute(startLoginPredicate, startLoginHandler).catch(() => {})
      routeArmed = false
      await loginButton.click()
      // Retry reaches the pending steps (§8.2 parity 41). No callback URL is
      // ever filled or submitted and no real OAuth completion is attempted (§11).
      await expect(openButton).toBeVisible()
      await expect(callbackInput).toBeVisible()
      await expect(callbackInput).toHaveAttribute('placeholder', LOOPBACK_PLACEHOLDER)
      await expect(callbackInput).toHaveValue('')
      await expect(submitButton).toBeVisible()
      await expect(submitButton).toBeDisabled()
      await expect(loginButton).toHaveCount(0)
      await expect(cancelButton).toBeVisible()
      await cancelButton.click()
      await expectCardResetAndTableUnchanged(rowTextBefore)
      expect(hits).toBe(1)

      // Close settings with Escape at the end.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      // 3. FAILURE if aborted start shows steps, toast wrong/missing, table mutates, or abort leaks serially — covered by the assertions above.
    } finally {
      // The single-use abort must NEVER leak into later serial tests: always
      // unroute in finally, then assert the teardown hit count.
      if (routeArmed) {
        await page.unroute(startLoginPredicate, startLoginHandler).catch(() => {})
        routeArmed = false
      }
      if (await settingsDialog.isVisible().catch(() => false)) {
        if (await cancelButton.isVisible().catch(() => false)) {
          await cancelButton.click().catch(() => {})
        }
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      if (hits > 0) expect(hits).toBe(1)
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
