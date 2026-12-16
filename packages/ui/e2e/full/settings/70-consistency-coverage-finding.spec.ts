/**
 * Consistency coverage finding via revoke (§8.5): revoking the seeded openai credential
 * (Kodama + Memory agent both use it, scenario 39/69 technique) makes 今すぐチェック report
 * 認証情報のないモデル = 2 with every other badge 0 in the fixed order, and two findings rows
 * (check 認証情報のないモデル / content openai の認証情報がありません / 対応 要対応 for
 * Memory agent and Kodama — generator-probed verbatim). Restoring the seeded credential
 * immediately and re-running the check returns all badges to 0 with
 * 不整合は見つかりませんでした。 and no findings table. Badge counts are parsed from the
 * badge elements, never hard-coded beyond the plan-probed 2 (with 0 anchors after restore).
 * The credential is ALWAYS restored in finally (re-register, poll the 有効 row, re-run
 * 今すぐチェック to the clean state best-effort, verify a chat token echoes once) so the
 * stack is never left credential-less. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'CONSIST70TOKEN'
const RESTORE_TOKEN = 'RESTORE70TOKEN'
const REVOKE_HEADING = 'openai の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'openai を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：Memory agent、Kodama。'
const CHECK_LABELS = [
  '再ログインが必要な認証情報',
  '認証情報のないモデル',
  '停止した削除処理',
  '所有者のいない記憶',
  '未適用の設定',
]
const COVERAGE_LABEL = '認証情報のないモデル'
const FINAL_CHECK_PREFIX = '最終チェック：'
const CLEAN_TEXT = '不整合は見つかりませんでした。'
const SUCCESS_TOAST = 'チェックしました'
const FINDING_CONTENT = 'openai の認証情報がありません'

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Consistency coverage finding via revoke, clean after restore', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden alertdialogs
    // may linger in the DOM, so alertdialog assertions use visibility, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const emptyText = settingsDialog.getByText('まだ登録されていません。', { exact: true })
    const providerInput = settingsDialog.getByRole('textbox', { name: '提供元', exact: true })
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    const revokeTrigger = openaiRow.getByRole('button', { name: '失効', exact: true }).first()
    const revokeDialog = page.getByRole('alertdialog').filter({ hasText: REVOKE_HEADING })
    const revokeConfirm = revokeDialog.getByRole('button', { name: '失効', exact: true })
    // Settings-scoped toasts: identical success toasts may overlap, so always take .first().
    const revokeToast = settingsDialog.getByText('失効させました').first()
    const registerToast = settingsDialog.getByText('認証情報を登録しました').first()
    const checkButton = settingsDialog.getByRole('button', { name: '今すぐチェック', exact: true })
    const badges = settingsDialog.locator('[data-slot="badge"]')
    // Toasts inside settings are scoped to the dialog 通知 region (there is also a page region).
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const checkToast = dialogNotifications.getByText(SUCCESS_TOAST, { exact: true }).first()
    const findingsRegion = settingsDialog.getByRole('region', { name: '検出された不整合' })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    let restored = false
    let cleanVerified = false
    let echoVerified = false

    const expectSingleValidOpenaiRow = async (): Promise<void> => {
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect(openaiRow).toContainText('有効')
      await expect(openaiRow).toContainText('に登録')
    }
    const openSection = async (name: string): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name, exact: true }).click()
    }
    const openCredentialsSection = async (): Promise<void> => {
      await openSection('認証情報')
      await expect(credentialsRegion).toBeVisible()
    }
    const registerSeededKey = async (): Promise<void> => {
      await openCredentialsSection()
      // Wait for the loaded list before filling キー: after a revoke the loaded state is the
      // empty text; filling earlier races the panel re-render (boot.ts registerCredential).
      await expect(emptyText).toBeVisible()
      await expect(providerInput).toHaveValue('openai')
      await expect(registerButton).toBeDisabled()
      await secretInput.fill(SEEDED_KEY)
      await expect(registerButton).toBeEnabled()
      await registerButton.click()
      await expect(registerToast).toBeVisible()
      await expectSingleValidOpenaiRow()
      restored = true
      await expect(emptyText).toHaveCount(0)
      await expect(secretInput).toHaveValue('')
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }
    const revokeSeededCredential = async (): Promise<void> => {
      await openCredentialsSection()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await revokeTrigger.click()
      await expect(revokeDialog).toBeVisible()
      await expect(revokeDialog.getByRole('heading', { name: REVOKE_HEADING })).toBeVisible()
      // The 失効 confirm stays disabled while the affected-agent list is loading; only
      // confirm once the exact list (Memory agent、Kodama) has rendered and it enables.
      await expect
        .poll(
          async () => {
            const text = (await revokeDialog.textContent()) ?? ''
            return text.includes('Memory agent、Kodama')
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(revokeDialog).toContainText(AFFECTED_TEXT)
      await expect(revokeConfirm).toBeEnabled()
      await revokeConfirm.click()
      await expect(revokeToast).toBeVisible()
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect(emptyText).toBeVisible()
      await expect(revokeDialog).toBeHidden()
    }
    // Parse the five badges in fixed DOM order; each is "{label} {count}" or "{label} 不明".
    const readBadgeCounts = async (): Promise<(number | null)[]> => {
      const badgeTexts = (await badges.allTextContents().catch(() => [])).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
      const counts: (number | null)[] = []
      for (let index = 0; index < CHECK_LABELS.length; index += 1) {
        const label = CHECK_LABELS[index] ?? ''
        const text = badgeTexts[index] ?? ''
        if (!text.startsWith(label)) {
          counts.push(null)
          continue
        }
        const rest = text.slice(label.length).trim()
        counts.push(rest === '不明' ? null : Number.parseInt(rest, 10))
      }
      return counts
    }
    const coverageCount = async (): Promise<number | null> => {
      const counts = await readBadgeCounts()
      return counts[CHECK_LABELS.indexOf(COVERAGE_LABEL)] ?? null
    }
    const expectBadgeTextsInOrder = async (expected: (number | null)[]): Promise<void> => {
      await expect
        .poll(async () => badges.count(), { timeout: 30_000, intervals: [250] })
        .toBe(CHECK_LABELS.length)
      const badgeTexts = (await badges.allTextContents()).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
      for (let index = 0; index < CHECK_LABELS.length; index += 1) {
        const label = CHECK_LABELS[index] ?? ''
        expect(badgeTexts[index] ?? '').toBe(label + ' ' + String(expected[index]))
      }
      expect(await readBadgeCounts()).toEqual(expected)
    }
    const runCheckAndPollClean = async (): Promise<void> => {
      await openSection('整合性')
      await expect(checkButton).toBeVisible()
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      // Poll the clean state itself (not just 最終チェック：, whose minute timestamp can be
      // unchanged between the revoked and restored runs): clean text plus coverage back to 0.
      await expect(settingsDialog.getByText(CLEAN_TEXT, { exact: true })).toBeVisible({
        timeout: 60_000,
      })
      await expect.poll(async () => coverageCount(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      // Identical success toasts can overlap in fast runs, so the toast assertion takes .first().
      await expect(checkToast).toBeVisible({ timeout: 30_000 })
    }
    const sendAndVerifyEcho = async (token: string): Promise<void> => {
      await composer.fill(token)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible yet, so
      // waitIdle alone could return on a false idle.
      await expect
        .poll(async () => userPillCount(page, token), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, token)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + token + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
    }

    try {
      // 1. Fresh seeded stack. Revoke openai (as 69; affected Kodama + Memory agent). 設定 > 整合性 > 今すぐチェック, poll 最終チェック.
      await revokeSeededCredential()
      await openSection('整合性')
      await expect(checkButton).toBeVisible()
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      // Poll the coverage badge itself as the completion signal: a stored 最終チェック： from
      // an earlier serial run could otherwise make a mere presence poll pass before this run.
      await expect.poll(async () => coverageCount(), { timeout: 60_000, intervals: [250] }).toBe(2)
      await expect
        .poll(
          async () => ((await settingsDialog.textContent()) ?? '').includes(FINAL_CHECK_PREFIX),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      // Toast 'チェックしました' in the SETTINGS toaster (§8.5/§8); identical toasts use .first().
      await expect(checkToast).toBeVisible({ timeout: 30_000 })
      // Badge '認証情報のないモデル' = 2 (probe-verified); other badges 0, fixed order (§8.5).
      await expectBadgeTextsInOrder([0, 2, 0, 0, 0])

      // 2. Read findings table 検出された不整合. Restore seeded credential immediately, re-run 今すぐチェック.
      await expect(findingsRegion).toBeVisible()
      const headerCells = (await findingsRegion.getByRole('columnheader').allTextContents()).map(
        (text) => text.replace(/\s+/g, ' ').trim(),
      )
      expect(headerCells).toEqual(['チェック', 'エージェント', '内容', '対応'])
      const allRows = findingsRegion.getByRole('row')
      await expect.poll(async () => allRows.count(), { timeout: 30_000, intervals: [250] }).toBe(3)
      const findings: string[][] = []
      for (let rowIndex = 1; rowIndex <= 2; rowIndex += 1) {
        const cells = (await allRows.nth(rowIndex).getByRole('cell').allTextContents()).map(
          (text) => text.replace(/\s+/g, ' ').trim(),
        )
        expect(cells).toHaveLength(4)
        // Rows: check '認証情報のないモデル', agents Kodama/Memory agent,
        // content 'openai の認証情報がありません', 対応 '要対応' (probe-verified verbatim, §8.5).
        expect(cells[0]).toBe(COVERAGE_LABEL)
        expect(cells[2]).toBe(FINDING_CONTENT)
        expect(cells[3]).toBe('要対応')
        findings.push(cells)
      }
      // Both agents appear exactly once; row order is not pinned (probe saw Memory agent first).
      expect(findings.map((cells) => cells[1]).sort()).toEqual(['Kodama', 'Memory agent'])
      // Restore the seeded credential immediately, then re-run the check.
      await registerSeededKey()
      await runCheckAndPollClean()
      // After restore+recheck: all 0, '不整合は見つかりませんでした。', no table (scenario 44 parity).
      await expectBadgeTextsInOrder([0, 0, 0, 0, 0])
      await expect(settingsDialog.getByText(CLEAN_TEXT, { exact: true })).toBeVisible()
      await expect(findingsRegion).toHaveCount(0)
      cleanVerified = true
      // Close settings and verify chat echoes once, proving the restored credential works.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await sendAndVerifyEcho(TOKEN)
      echoVerified = true
      await expect(composer).toBeEnabled()

      // 3. Check failure conditions: coverage badge not 2 while revoked, findings rows
      // deviating from the verbatim tuples, or non-clean state after restore+recheck —
      // covered by the parsed-badge and findings assertions above.
    } finally {
      // CRITICAL RESTORE RULE: always re-register the seeded key (poll the 有効 row) if the
      // main flow did not already restore it, re-run 今すぐチェック and poll the clean state
      // best-effort if that never verified, and verify a chat token echoes once
      // (pill-before-waitIdle) if the main flow never got there — never leave the stack
      // credential-less or with a stale revoked consistency result, even on failure.
      try {
        if (await revokeDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
        }
        if (!restored) {
          await openCredentialsSection()
          await expect
            .poll(async () => (await openaiRow.count()) > 0 || (await emptyText.count()) > 0, {
              timeout: 30_000,
              intervals: [250],
            })
            .toBe(true)
          if ((await openaiRow.count()) === 0) {
            await registerSeededKey()
          } else {
            await expectSingleValidOpenaiRow()
            restored = true
          }
        }
      } catch {
        // Best-effort restore only: swallow here so the original failure stays the signal.
      }
      try {
        if (restored && !cleanVerified) {
          await runCheckAndPollClean()
          await expectBadgeTextsInOrder([0, 0, 0, 0, 0])
          await expect(findingsRegion).toHaveCount(0)
          cleanVerified = true
        }
      } catch {
        // Best-effort clean-state recheck only.
      }
      try {
        if (!echoVerified && restored) {
          if (await settingsDialog.isVisible().catch(() => false)) {
            await page.keyboard.press('Escape').catch(() => {})
            await expect(settingsDialog)
              .toBeHidden()
              .catch(() => {})
          }
          await sendAndVerifyEcho(RESTORE_TOKEN)
          echoVerified = true
        }
      } catch {
        // Best-effort echo verification only.
      }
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
