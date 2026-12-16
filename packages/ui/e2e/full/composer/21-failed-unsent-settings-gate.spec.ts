/**
 * Failed/unsent lists while unavailable and settings-gate blocked send (§6): a failed-list
 * item keeps 再送 disabled but 破棄 working while the agent is paused; a send attempted while
 * a profile config save is pending is blocked by the settings gate when that save fails
 * (toast 送信を中止しました + 設定を保存できませんでした), landing in 未送信のメッセージ
 * when the composer holds other text, or back in the textarea when it is empty.
 *
 * Generator discovery (browser network log on the seeded stack): both requests are
 * browser-visible POSTs to SvelteKit remote functions on the UI origin —
 * /_app/remote/<build-hash>/sendInput (admission) and
 * /_app/remote/<build-hash>/saveSettings (profile config autosave). The hash is
 * build-specific, so interception matches the pathname suffixes only, single-use.
 * Aborting a lone saveSettings does NOT latch the gate: the panel toasts
 * 設定を保存できませんでした and auto-retries successfully. The gate blocks only a send
 * that is waiting on the pending save when that save fails, so the gate cycle below holds
 * the first save briefly, sends during the wait, and then aborts it once.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN_A = 'GATE21A'
const TOKEN_B = 'GATE21B'
const TOKEN_C = 'GATE21C'
const OTHER_TEXT = 'GATE21OTHER'

// Remote functions discovered from the browser network log (see header).
const isSendInput = (url: URL): boolean => url.pathname.endsWith('/sendInput')
const isSaveSettings = (url: URL): boolean => url.pathname.endsWith('/saveSettings')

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

  test('Failed/unsent lists while unavailable and settings-gate blocked send', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sheetGroup = page.locator('[aria-label="送信前のメッセージ"]')
    const settingsButton = page.getByRole('button', { name: '設定' }).first()
    const modelButton = page.getByRole('button', { name: /^モデル / })
    const failedItem = (token: string) =>
      sheetGroup
        .getByRole('region', { name: '送信に失敗したメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: token })
    const unsentItem = (token: string) =>
      sheetGroup
        .getByRole('region', { name: '未送信のメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: token })
    // Abort exactly one sendInput admission, then let every later request through.
    const abortNextSendInput = async (): Promise<() => Promise<void>> => {
      let aborted = false
      const handler = async (route: Route): Promise<void> => {
        if (!aborted) {
          aborted = true
          await route.abort()
          return
        }
        await route.continue()
      }
      await page.route(isSendInput, handler)
      return async () => {
        await page.unroute(isSendInput, handler).catch(() => {})
      }
    }
    // Toasts overlay the profile panel; dismiss them before panel clicks.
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
    const selectModel = async (model: string): Promise<void> => {
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      await page
        .getByRole('option', {
          name: new RegExp('^' + model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(（選択中）)?$'),
        })
        .click()
      await expect(page.getByRole('button', { name: 'モデル ' + model })).toBeVisible({
        timeout: 30_000,
      })
    }
    // A latched save failure from a gate cycle must be retried explicitly, and the
    // restored model must be forced through an idle application + settings parity poll:
    // picker text alone is only the desired local draft, and closing the page inside
    // the 600ms debounce window can drop the restore save (observed in the full run).
    const resolveSaveFailure = async (): Promise<void> => {
      const retry = page.getByRole('button', { name: 'もう一度保存' }).first()
      if (await retry.isVisible().catch(() => false)) {
        await retry.click().catch(() => {})
      }
    }
    const expectAppliedParity = async (): Promise<void> => {
      await settingsButton.click()
      const settingsCell = page
        .getByRole('region', { name: 'エージェント一覧' })
        .getByRole('row')
        .filter({ hasText: 'assistant' })
        .getByRole('cell')
        .nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await settingsCell.textContent().catch(() => '')) ?? '').trim()
            const match = /^(\d+) \/ (\d+)$/.exec(text)
            return match !== null && match[1] === match[2]
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await page.keyboard.press('Escape')
    }
    // Hold the first saveSettings briefly then abort it once; later saves (the panel's
    // auto-retry) pass through. Returns a probe for whether the held save was dispatched.
    const armDelayedSaveFailure = async (): Promise<{
      wasSeen: () => boolean
      unroute: () => Promise<void>
    }> => {
      let seen = false
      let aborted = false
      const handler = async (route: Route): Promise<void> => {
        if (!aborted) {
          aborted = true
          seen = true
          await new Promise<void>((resolve) => {
            setTimeout(() => resolve(), 6000)
          })
          await route.abort().catch(() => {})
          return
        }
        await route.continue()
      }
      await page.route(isSaveSettings, handler)
      return {
        wasSeen: () => seen,
        unroute: async () => {
          await page.unroute(isSaveSettings, handler).catch(() => {})
        },
      }
    }
    // One settings-gate cycle: change model (save pends, then fails once), send during the
    // wait; optionally type other text meanwhile so the blocked draft cannot return to the
    // (now non-empty) composer and must land in the unsent list instead.
    const runGateCycle = async (
      targetModel: string,
      gateToken: string,
      otherTextWhileWaiting: string | null,
    ): Promise<void> => {
      await closeToasts()
      const arm = await armDelayedSaveFailure()
      // Inline picker steps (not selectModel): the save must be intercepted before it fires.
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(targetModel)
      await page.getByRole('option', { name: targetModel, exact: true }).click()
      await expect.poll(() => arm.wasSeen(), { timeout: 30_000, intervals: [250] }).toBe(true)
      await composer.fill(gateToken)
      await composer.press('Enter')
      if (otherTextWhileWaiting !== null) {
        await composer.fill(otherTextWhileWaiting)
      }
      const gateToast = page
        .locator('[data-slot="toast"]')
        .filter({ hasText: '送信を中止しました' })
      await expect(gateToast).toBeVisible({ timeout: 30_000 })
      await expect(gateToast).toContainText('設定を保存できませんでした')
      await arm.unroute()
    }
    const resumeAgent = async (): Promise<void> => {
      await closeToasts()
      await settingsButton.click()
      await page.getByRole('button', { name: '再開', exact: true }).first().click()
      await expect(page.getByText('Kodama を再開しました')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(composer).toBeEnabled()
    }
    try {
      const callsBefore = (await fakeState()).calls.length

      // 1. Fresh seeded stack. Create a failed-list item via single-use admission abort (technique as in scenario 16) for token GATE21A. Then pause Kodama via settings (confirm), closing settings afterwards.
      const unrouteAbort = await abortNextSendInput()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      const failedA = failedItem(TOKEN_A)
      await expect(failedA).toBeVisible({ timeout: 30_000 })
      await expect(failedA.getByRole('button', { name: '再送' })).toBeEnabled()
      await expect(failedA.getByRole('button', { name: '破棄' })).toBeEnabled()
      expect(await userPillCount(page, TOKEN_A)).toBe(0)
      await unrouteAbort()

      await settingsButton.click()
      await page.getByRole('button', { name: '一時停止', exact: true }).first().click()
      const confirmDialog = page.getByRole('alertdialog')
      await expect(confirmDialog).toContainText('Kodama を一時停止しますか？')
      await confirmDialog.getByRole('button', { name: '一時停止', exact: true }).click()
      await expect(page.getByText('Kodama を一時停止しました')).toBeVisible()
      await page.keyboard.press('Escape')

      // While unavailable, textarea shows 一時停止中のため送信できません; in 送信に失敗したメッセージ the item's 再送 is disabled but 破棄 still works (§6 list 2).
      await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
      await expect(page.getByLabel('一時停止中のため送信できません')).toBeDisabled()
      await expect(failedA.getByRole('button', { name: '再送' })).toBeDisabled()
      await expect(failedA.getByRole('button', { name: '破棄' })).toBeEnabled()

      // 2. Click 破棄 for GATE21A (no pill/call), resume the agent. Then settings-gate variant: start a profile config edit that fails to save (abort the config-save remote request once — discover endpoint from network log), return to composer holding other text, and send token GATE21B.
      await failedA.getByRole('button', { name: '破棄' }).click()
      await expect(failedA).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_A)).toBe(0)
      await resumeAgent()

      // Send is blocked with toast 送信を中止しました plus reason 設定を保存できませんでした (§6 settings gate); with non-empty composer the draft lands in 未送信のメッセージ with 送る / 破棄 (and 入力欄に戻す only when composer empty) (§6 list 3); if the composer is empty the draft returns to the textarea instead (§6).
      await runGateCycle('GPT-5.1', TOKEN_B, OTHER_TEXT)
      const unsentB = unsentItem(TOKEN_B)
      await expect(unsentB).toBeVisible({ timeout: 30_000 })
      await expect(unsentB.getByRole('button', { name: '送る' })).toBeEnabled()
      await expect(unsentB.getByRole('button', { name: '入力欄に戻す' })).toBeDisabled()
      await expect(unsentB.getByRole('button', { name: '破棄' })).toBeEnabled()
      await expect(composer).toHaveValue(OTHER_TEXT)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      // 入力欄に戻す enables once the composer is empty; discard the draft instead.
      await composer.fill('')
      await expect(unsentB.getByRole('button', { name: '入力欄に戻す' })).toBeEnabled()
      await unsentB.getByRole('button', { name: '破棄' }).click()
      await expect(unsentB).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      // Empty-composer branch: the blocked draft returns to the textarea, no unsent entry.
      await runGateCycle('GPT-4', TOKEN_C, null)
      await expect(composer).toHaveValue(TOKEN_C)
      await expect(unsentItem(TOKEN_C)).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_C)).toBe(0)
      await composer.fill('')

      // 3. Restore routing/saves, resume if paused (finally), clear any leftover draft via the listed actions.
      await closeToasts()
      await selectModel('GPT-6 Luna')
      await resolveSaveFailure()
      // Force the held config to apply at idle, then prove durable parity so later
      // serial files do not inherit GPT-4 from a dropped restore save.
      await composer.fill('RESTORE21TOKEN')
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, 'RESTORE21TOKEN'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expectAppliedParity()
      const allCalls = (await fakeState()).calls.slice(callsBefore)
      for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) {
        expect(await userPillCount(page, token)).toBe(0)
        expect(
          allCalls.some(
            (c) => c.lastUserText === token || c.userTexts.some((t) => t.includes(token)),
          ),
        ).toBe(false)
      }
    } finally {
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await closeToasts().catch(() => {})
      // Never leave the only agent paused.
      const paused = await page
        .getByText('一時停止中のため送信できません')
        .isVisible()
        .catch(() => false)
      if (paused) {
        await resumeAgent().catch(() => {})
      }
      // Clear leftover failed/unsent items so later serial tests are not poisoned.
      for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) {
        const failedDiscard = failedItem(token).getByRole('button', { name: '破棄' })
        if (await failedDiscard.isVisible().catch(() => false)) {
          await failedDiscard.click().catch(() => {})
        }
        const unsentDiscard = unsentItem(token).getByRole('button', { name: '破棄' })
        if (await unsentDiscard.isVisible().catch(() => false)) {
          await unsentDiscard.click().catch(() => {})
        }
      }
      await composer.fill('').catch(() => {})
      // Restore the seeded model for later serial scenarios.
      const modelLabel = await modelButton
        .first()
        .textContent()
        .catch(() => null)
      if (modelLabel !== null && !modelLabel.includes('GPT-6 Luna')) {
        await closeToasts().catch(() => {})
        await selectModel('GPT-6 Luna').catch(() => {})
        await resolveSaveFailure().catch(() => {})
        await expectAppliedParity().catch(() => {})
      }
      await waitIdle(page).catch(() => {})
    }

    // 4. Check failure conditions: 再送 enabled while paused, 破棄 blocked while paused, blocked-gate draft vanishing without an unsent/failed entry, or a toast reason contradicting §6 — covered by the steps above.
  })
})
