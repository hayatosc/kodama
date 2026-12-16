/**
 * Keyboard-only journey (§5/§6/§8/§10.8): from body focus, Tab reaches the
 * composer textarea (aria-label Kodamaにメッセージ; the 会話履歴 region carries
 * tabindex 0) within a bounded walk and Enter sends exactly once; while a run
 * is in flight, Shift+Tab from the textarea lands on the 停止 button (it sits
 * before the input in the composer) and Enter stops the run (fake call aborted,
 * pill once, no echo); the native settings dialog traps Tab inside itself and
 * Escape restores focus to the 設定 trigger. A page.on('dialog') guard accepts
 * and records any window.confirm (未保存の設定があります。保存せずに移動しますか？)
 * so an unsaved-settings prompt can never hang the journey. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN_OPEN = 'KB50OPEN'
const TOKEN_A = 'KB50A'
const CONFIRM_TEXT = '未保存の設定があります。保存せずに移動しますか？'

test.describe.serial('§8 Hash routing, §9 recovery/contracts, keyboard journeys', () => {
  let page: Page
  const dialogMessages: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    // Accept + record any unsaved-settings confirm so navigation cannot hang.
    page.on('dialog', async (dialog) => {
      dialogMessages.push(dialog.message())
      await dialog.accept().catch(() => {})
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

  test('Keyboard-only journey: reach composer, send, Shift+Tab to 停止, focus trap', async () => {
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const stopButton = page.getByRole('button', { name: '停止' })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    // The settings dialog is identified by the settings nav it contains (see scenario 31).
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const activeLabel = async (): Promise<string | null> =>
      page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null)
    try {
      // 1. Fresh seeded stack, desktop. Starting from body focus, Tab repeatedly (record order) until the composer textarea (aria-label Kodamaにメッセージ） is focused; type a unique keyboard token and press Enter.
      await page.evaluate(() => {
        const el = document.activeElement
        if (el instanceof HTMLElement) el.blur()
      })
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.tagName), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('BODY')
      const tabOrder: Array<string | null> = []
      let reachedComposer = false
      // Cap scales with shared-stack growth: in a full serial run the transcript holds
      // 60+ turns (tool summaries, copy buttons) plus extra sidebar rows from approval
      // files, all of which are Tab stops before the composer. 40 was only enough on a
      // fresh stack.
      for (let i = 0; i < 250; i++) {
        await page.keyboard.press('Tab')
        const label = await activeLabel()
        tabOrder.push(label)
        if (label === 'Kodamaにメッセージ') {
          reachedComposer = true
          break
        }
      }
      expect(
        reachedComposer,
        'composer not reached within 250 Tabs; order=' + JSON.stringify(tabOrder),
      ).toBe(true)
      await expect(composer).toBeFocused()
      // The conversation region is keyboard-scrollable (tabindex 0, §5).
      await expect(page.getByRole('region', { name: '会話履歴' })).toHaveAttribute('tabindex', '0')
      await page.keyboard.type(TOKEN_OPEN)
      await expect(composer).toHaveValue(TOKEN_OPEN)
      await page.keyboard.press('Enter')
      // Poll placement first: right after Enter the run has not started, so waitIdle alone
      // can report a false idle before the pill is placed.
      await expect
        .poll(async () => userPillCount(page, TOKEN_OPEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_OPEN)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_OPEN))).toHaveCount(1)
      await expect(composer).toHaveValue('')

      // 2. Running variant: delayMs 8000, send token KB50A, poll running, focus textarea, press Shift+Tab. Focus moves to 停止 button. Pressing Enter on the stop button stops the run: fake call aborted, token pill once no echo. Reset delay in finally.
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ delayMs: 8000 })
      await composer.focus()
      await page.keyboard.type(TOKEN_A)
      await page.keyboard.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.focus()
      await page.keyboard.press('Shift+Tab')
      await expect(stopButton).toBeFocused()
      await expect
        .poll(async () => activeLabel(), { timeout: 30_000, intervals: [250] })
        .toBe('停止')
      await page.keyboard.press('Enter')
      await fakeControl({ delayMs: 0 })
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(0)
      await expect
        .poll(
          async () => {
            const call = (await fakeState()).calls
              .slice(callsBefore)
              .find((c) => c.lastUserText === TOKEN_A)
            return call?.aborted ?? false
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      const callA = (await fakeState()).calls
        .slice(callsBefore)
        .find((c) => c.lastUserText === TOKEN_A)
      expect(callA?.status).toBe('aborted')

      // 3. Dialog trap variant: open 設定， Tab many times. Focus cycles within the settings dialog and never lands on background workspace controls while open; closing restores focus to 設定.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab')
        const where = await page.evaluate(() => {
          const el = document.activeElement
          const dlg = [...document.querySelectorAll('dialog')].find((d) =>
            d.querySelector('nav[aria-label="設定の項目"]'),
          )
          return {
            tagName: el?.tagName ?? '',
            inside: Boolean(dlg && el && dlg.contains(el)),
            dialogOpen: dlg?.open ?? false,
          }
        })
        // D13 fixed: the dialog traps Tab explicitly (containTab), so focus cycles
        // inside without the former BODY dead stop at the wrap point.
        expect(
          where.inside,
          'Tab ' + String(i + 1) + ' landed outside dialog on <' + where.tagName + '>',
        ).toBe(true)
        expect(where.dialogOpen).toBe(true)
      }
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(settingsButton).toBeFocused()
      await expect
        .poll(async () => activeLabel(), { timeout: 30_000, intervals: [250] })
        .toBe('設定')

      // 4. Check failure conditions: FAIL if composer unreachable by keyboard, Shift+Tab does not reach 停止 while running, or Tab escapes the modal dialog to background controls — covered above; any recorded confirm prompt is asserted by exact text.
      for (const message of dialogMessages) {
        expect(message).toBe(CONFIRM_TEXT)
      }
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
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
