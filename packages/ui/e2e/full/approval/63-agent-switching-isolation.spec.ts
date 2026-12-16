// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Agent switching isolation: history + settings drafts (§9/§10.4/§8.1/§4/§5).
 * ProbeSixtyThree is created via the fake-create approve flow; SWITCH63K is
 * sent only in Kodama and SWITCH63P only in probe63, each transcript is
 * checked transcript-scoped (sidebar previews never counted) after switching
 * back and forth. Generator probe observed: aria-current follows the open
 * agent, the main region is named '{名前} との会話' with heading '{名前}' and
 * composer '{名前}にメッセージ', and the Kodama settings 名前 draft
 * (KodamaDraft63, never saved) survives a probe63 detail round-trip while
 * probe63 detail stays pristine. Composer draft retention has no SPEC clause:
 * the probe observed the Kodama composer value retained after a round-trip
 * and never sent; that outcome is recorded as a test.info annotation below
 * and only the no-send/no-duplicate invariant is asserted. Cleanup restores
 * the Kodama name pristine in finally (fill back, never click 変更） and
 * deletes probe63 (poll 削除待ち）, never Kodama. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const SLUG = 'probe63'
const DISPLAY_NAME = 'ProbeSixtyThree'
const MESSAGE = '[e2e:create] ProbeSixtyThree | probe63'
const HEADING = 'create_agent の実行に承認が必要です'
const TOKEN_K = 'SWITCH63K'
const TOKEN_P = 'SWITCH63P'
const COMPOSER_DRAFT = 'COMPOSERDRAFT63K'
const NAME_DRAFT = 'KodamaDraft63'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'

test.describe.serial('A. Approval card via fake create_agent (round-1 scenario 08)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Agent switching isolation: history + settings drafts', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const kodamaLink = kodamaRow.getByRole('link', { name: 'Kodama', exact: true })
    const probeLink = probeRow.getByRole('link', { name: DISPLAY_NAME, exact: true })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    const nameTextbox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugTextbox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const backToListButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
    })
    let deleted = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const approvalEchoCount = async (): Promise<number> =>
      countInTranscript(
        await transcriptText(),
        'fake-answer[[Event source=approval (create_agent)]',
      )
    const openConversation = async (button: typeof probeSidebarButton): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    // Cleanup deletes only the probe63 row — never Kodama (scoped inside probeRow).
    // Success is a 削除待ち row or the row being gone.
    const deleteProbe63 = async (): Promise<void> => {
      await openAgentsSection()
      if ((await probeRow.count().catch(() => 0)) === 0) {
        deleted = true
        return
      }
      const initialText = (
        (await probeRow
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
      if (initialText.includes('削除待ち')) {
        deleted = true
        return
      }
      // The hidden delete alertdialog reuses the trigger name, so the row trigger
      // is the first 削除 match in DOM order.
      await probeRow.getByRole('button', { name: '削除', exact: true }).first().click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expect
        .poll(
          async () => {
            if ((await probeRow.count().catch(() => 0)) === 0) return 'gone'
            const text = (
              (await probeRow
                .first()
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            return text.includes('削除待ち') && text.includes('に削除') ? text : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      deleted = true
    }
    // Restore the Kodama 名前 pristine in finally: navigate to the Kodama
    // detail and fill the draft back to Kodama — never click 変更， and never
    // fill the probe name into Kodama's textbox (or vice versa).
    const restoreKodamaNamePristine = async (): Promise<void> => {
      await openAgentsSection()
      await expect
        .poll(async () => kodamaLink.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await kodamaLink.click()
      await expect(nameTextbox).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => nameTextbox.inputValue().catch(() => ''), {
          timeout: 30_000,
          intervals: [250],
        })
        .not.toBe('')
      if ((await nameTextbox.inputValue().catch(() => '')) !== 'Kodama') {
        await nameTextbox.fill('Kodama')
        await expect(nameTextbox).toHaveValue('Kodama')
      }
    }

    try {
      // 1. Fresh seeded stack + fake-create. Create probe63 via approve. Send SWITCH63K in Kodama, SWITCH63P in probe63 (waitTranscriptLoaded+waitIdle each); switch back/forth twice.
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the pill delta before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeSixtyThree"')
      await expect(card.locator('pre')).toContainText('"slug": "probe63"')
      await expect(approveButton).toBeEnabled()
      await expect(denyButton).toBeEnabled()
      // Baseline-delta: earlier serial files leave approval echoes behind.
      const approvalEchoesBefore = await approvalEchoCount()
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => (await approvalEchoCount()) - approvalEchoesBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      // Kodama transcript: SWITCH63K exactly once (pill + echo), SWITCH63P absent.
      // Transcript-scoped only — the sidebar previews carrying these tokens are
      // never counted.
      const kEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[' + TOKEN_K + ']',
      )
      await kodamaComposer.fill(TOKEN_K)
      await kodamaComposer.press('Enter')
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[' + TOKEN_K + ']') -
            kEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => userPillCount(page, TOKEN_K), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(countInTranscript(await transcriptText(), TOKEN_P)).toBe(0)
      // probe63 transcript: SWITCH63P exactly once (pill + echo), SWITCH63K absent.
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'ProbeSixtyThree との会話' })).toBeVisible()
      await expect(
        page.getByRole('heading', { name: DISPLAY_NAME, exact: true }).first(),
      ).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(null)
      const pEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[' + TOKEN_P + ']',
      )
      await probeComposer.fill(TOKEN_P)
      await probeComposer.press('Enter')
      // Poll the token echo before waitIdle per conversation (false-idle guard).
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[' + TOKEN_P + ']') -
            pEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => userPillCount(page, TOKEN_P), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(countInTranscript(await transcriptText(), TOKEN_K)).toBe(0)
      // Switch back/forth twice: each transcript still carries only its own token.
      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Kodama', exact: true }).first()).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      expect(await userPillCount(page, TOKEN_K)).toBe(1)
      expect(countInTranscript(await transcriptText(), 'fake-answer[' + TOKEN_K + ']')).toBe(1)
      expect(countInTranscript(await transcriptText(), TOKEN_P)).toBe(0)
      // Switching restarts at latest: the newest Kodama echo is present after return.
      await expect(transcript.getByText(/fake-answer\[SWITCH63K\]/).first()).toBeVisible()
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'ProbeSixtyThree との会話' })).toBeVisible()
      expect(await userPillCount(page, TOKEN_P)).toBe(1)
      expect(countInTranscript(await transcriptText(), 'fake-answer[' + TOKEN_P + ']')).toBe(1)
      expect(countInTranscript(await transcriptText(), TOKEN_K)).toBe(0)
      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      expect(await userPillCount(page, TOKEN_K)).toBe(1)
      expect(countInTranscript(await transcriptText(), TOKEN_P)).toBe(0)

      // 2. Settings drafts: dirty Kodama 名前 to KodamaDraft63 (NO save), open probe63 detail via table link, back to Kodama detail. Restore pristine in finally (never save probe name). Composer unsent texts per agent: invariant-only.
      // Composer invariant-only probe: an unsent Kodama draft is never sent by
      // switching and never appears in either transcript. Observed outcome
      // (no SPEC clause): the Kodama composer value was retained after the
      // round-trip — recorded as an annotation, not asserted.
      await kodamaComposer.fill(COMPOSER_DRAFT)
      await openConversation(probeSidebarButton)
      await expect(probeComposer).toHaveValue('')
      expect(await userPillCount(page, COMPOSER_DRAFT)).toBe(0)
      expect(countInTranscript(await transcriptText(), COMPOSER_DRAFT)).toBe(0)
      await openConversation(kodamaSidebarButton)
      const observedComposerDraft = await kodamaComposer.inputValue().catch(() => '')
      test.info().annotations.push({
        type: 'composer-draft-observed-63',
        description:
          'Kodama composer value after agent round-trip: ' +
          JSON.stringify(observedComposerDraft) +
          ' (no SPEC clause; only no-send asserted)',
      })
      expect(await userPillCount(page, COMPOSER_DRAFT)).toBe(0)
      expect(await userPillCount(page, TOKEN_K)).toBe(1)
      await kodamaComposer.fill('')
      await openAgentsSection()
      await kodamaLink.click()
      await expect(
        settingsDialog.getByRole('heading', { name: 'Kodama', exact: true }),
      ).toBeVisible()
      await expect(nameTextbox).toHaveValue('Kodama')
      await nameTextbox.fill(NAME_DRAFT)
      await expect(nameTextbox).toHaveValue(NAME_DRAFT)
      // No save: back to the list, the saved row still shows Kodama.
      await backToListButton.click()
      await expect(agentsRegion).toBeVisible()
      await expect(kodamaLink).toBeVisible()
      await expect(probeLink).toBeVisible()
      // probe63 detail pristine: the Kodama draft does not bleed across agents.
      await probeLink.click()
      await expect(
        settingsDialog.getByRole('heading', { name: DISPLAY_NAME, exact: true }),
      ).toBeVisible()
      await expect(nameTextbox).toHaveValue(DISPLAY_NAME)
      await expect(slugTextbox).toHaveValue(SLUG)
      // Back to Kodama detail: the unsaved draft survives the round-trip (§8.1).
      await backToListButton.click()
      await expect(agentsRegion).toBeVisible()
      await kodamaLink.click()
      await expect(
        settingsDialog.getByRole('heading', { name: 'Kodama', exact: true }),
      ).toBeVisible()
      await expect(nameTextbox).toHaveValue(NAME_DRAFT)
      await expect(slugTextbox).toHaveValue('assistant')
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Restore pristine Kodama name (fill back, never 変更 with any name),
      // clear any unsent composer draft without sending, then delete probe63
      // if still present (poll 削除待ち）. Never delete or rename Kodama.
      try {
        await restoreKodamaNamePristine()
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      try {
        await closeSettings()
        if (await kodamaComposer.isVisible().catch(() => false)) {
          await kodamaComposer.fill('')
        }
      } catch {
        // Best-effort clear only.
      }
      try {
        await deleteProbe63()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {
        // Best-effort close/deny only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup deleted probe63
    // (polled 削除待ち or row gone inside deleteProbe63).
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
