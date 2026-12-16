/**
 * Kodama slug-rename main fallback in isolated stack (scenario 102).
 *
 * Why isolation: this spec renames the SEEDED agent's own slug away from
 * 'assistant'. In the shared serial full-suite stack (state wiped only at
 * webServer start) that would poison main-agent derivation for every
 * later file if a restore poll lagged or failed (93 asserts Kodama's
 * slug cell stays 'assistant'). The dedicated slug-rename config confines
 * the blast radius to its own wiped state, runs on its own ports
 * (UI 5179 / agents 5192 / fake 4015, state .stack-state-slugrename), and
 * this file lives in e2e/slug-rename/ outside e2e/full/ so the full-suite
 * config never collects it. Kodama is the SOLE working agent by design:
 * no second agent is created, because listAgents is newest-first and a
 * newer agent would become working[0] and change the fallback target.
 *
 * Generator verification ran on the NORMAL MCP stack (UI 5176), not the
 * isolated stack, and was probe-adjacent only:
 * it opened 設定 > エージェント > Kodama detail without saving and
 * confirmed 名前=Kodama, スラッグ=assistant, 変更 disabled, the back
 * button and the dialog-scoped 通知 region, then closed with Esc. The
 * shared stack's Kodama slug was never renamed (that would poison the
 * session); the rename locators below are reused verbatim from round-3
 * scenario 93's proven probe-agent flow on the same detail component.
 * No live Kodama rename was probed in the shared stack - this
 * isolated-stack run is the probe. The slug is restored to 'assistant'
 * in finally and a failed restore poll fails the test loudly; Kodama is
 * never deleted.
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
} from '../boot.ts'

const TOKEN_A = 'SLUG102TOKEN'
const TOKEN_B = 'SLUG102BTOKEN'
const ORIGINAL_SLUG = 'assistant'
const RENAMED_SLUG = 'kodama-renamed'

test.describe.serial('8. Settings dialog - agents section (isolated slug-rename stack)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('KODAMA SLUG-RENAME main fallback in isolated stack', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    const agentsSectionHeading = sidebarNav.getByRole('heading', {
      name: 'エージェント',
      exact: true,
    })
    const systemSectionHeading = sidebarNav.getByRole('heading', {
      name: 'システム',
      exact: true,
    })
    const mainButton = page.getByRole('button', { name: /^メイン Kodama/ }).first()
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains;
    // hidden alertdialogs may linger in the DOM, so visibility is
    // asserted, not detachment (32/33/93 parity).
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    // Keyed by the display name Kodama, which survives the slug rename,
    // so this row locator works before and after renaming.
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'Kodama' })
    const settingsMemoryRow = agentsTable.getByRole('row').filter({ hasText: 'Memory agent' })
    const nameBox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugBox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const changeButton = settingsDialog.getByRole('button', { name: '変更', exact: true })
    const backButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
      exact: true,
    })
    // Toasts inside settings are scoped to the dialog 通知 region (33/93 parity).
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    let slugRestored = false

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const echoFor = (token: string): string => 'fake-answer[' + token + ']'
    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
      await expect(agentsTable).toBeVisible()
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    // Poll the Kodama slug cell (name cell 0) until it carries bySlug and
    // not the other slug; the display name stays Kodama throughout.
    const pollSlugCell = async (bySlug: string): Promise<void> => {
      const otherSlug = bySlug === ORIGINAL_SLUG ? RENAMED_SLUG : ORIGINAL_SLUG
      await expect
        .poll(
          async () => {
            const text = (
              (await kodamaRow
                .getByRole('cell')
                .nth(0)
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            if (!text.includes(bySlug) || text.includes(otherSlug)) return ''
            if (!text.includes('Kodama')) return ''
            return text
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible()
    }
    const openKodamaDetail = async (): Promise<void> => {
      await openAgentsSection()
      await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).first().click()
      await expect(slugBox).toBeVisible({ timeout: 30_000 })
      await expect(nameBox).toHaveValue('Kodama')
      await expect(
        settingsDialog.getByRole('heading', { name: 'Kodama', exact: true }),
      ).toBeVisible()
    }
    // Rename Kodama's slug (93 flow verbatim, same detail component):
    // fill スラッグ (never empty), poll 変更 enabled, click, poll the
    // scoped settings-dialog 通知 toast quickly (transient, .first()),
    // back to the table and poll the slug cell.
    const renameKodamaSlug = async (bySlug: string): Promise<void> => {
      await openKodamaDetail()
      await slugBox.fill(bySlug)
      await expect(changeButton).toBeEnabled({ timeout: 30_000 })
      await changeButton.click()
      await expect(
        dialogNotifications.getByText('名前とスラッグを変更しました').first(),
      ).toBeVisible({ timeout: 30_000 })
      await expect(slugBox).toHaveValue(bySlug)
      await expect(changeButton).toBeDisabled()
      await backButton.click()
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
      await pollSlugCell(bySlug)
    }
    // Idempotent restore for finally: no-op only when the table already
    // shows the original slug, otherwise rename back with the table poll
    // inside renameKodamaSlug. A failure here throws to the finally flag.
    const ensureSlugRestored = async (): Promise<void> => {
      await openAgentsSection()
      const text = (
        (await kodamaRow
          .getByRole('cell')
          .nth(0)
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
      if (text.includes(ORIGINAL_SLUG) && !text.includes(RENAMED_SLUG)) {
        await expect(kodamaRow.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible()
        return
      }
      await renameKodamaSlug(ORIGINAL_SLUG)
    }

    try {
      // 2. Starting state: fresh isolated stack seeded via boot ensureWorkspace (empty state -> register credential sk-fake-e2e-key-0123456789 -> first agent Kodama, slug 'assistant'; SOLE working agent by design - do NOT create a second agent first). Baselines: 設定 agents table Kodama slug cell 'assistant'; sidebar button name starts 'メイン Kodama'; sections: 'エージェント' heading ABSENT (working minus main is empty), 'システム' section with Memory agent present. Send 'SLUG102TOKEN' from Kodama; poll pill delta, waitIdle, assert echo exactly once.
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await openAgentsSection()
      await expect(kodamaRow).toHaveCount(1)
      await pollSlugCell(ORIGINAL_SLUG)
      await expect(
        settingsMemoryRow.getByRole('link', { name: 'Memory agent', exact: true }),
      ).toBeVisible()
      await closeSettings()
      const pillABefore = await userPillCount(page, TOKEN_A)
      const echoABefore = countInTranscript(await transcriptText(), echoFor(TOKEN_A))
      expect(pillABefore).toBe(0)
      expect(echoABefore).toBe(0)
      await kodamaComposer.fill(TOKEN_A)
      await kodamaComposer.press('Enter')
      // Poll the pill delta before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => (await userPillCount(page, TOKEN_A)) - pillABefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), echoFor(TOKEN_A)) - echoABefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(countInTranscript(await transcriptText(), echoFor(TOKEN_A))).toBe(1)

      // 3. Rename Kodama's own slug (93 flow verbatim, same agent-detail component): 設定 > エージェント > Kodama detail; set スラッグ textbox from 'assistant' to 'kodama-renamed' (never empty); poll 変更 enabled; click 変更; poll the scoped settings-dialog 通知 toast '名前とスラッグを変更しました' quickly (transient, 33/93 parity); back to agents table and poll Kodama's slug cell = 'kodama-renamed' with name cell still 'Kodama'.
      await renameKodamaSlug(RENAMED_SLUG)

      // 4. Close 設定 (Esc). Assert fallback continuity in the sidebar and conversation; send a second token 'SLUG102BTOKEN' from Kodama and waitIdle. Main slot STILL Kodama (button name starts 'メイン Kodama' via the working[0] fallback), 'エージェント' heading still absent, 'システム' still lists Memory agent, conversation 'Kodama との会話' + composer 'Kodamaにメッセージ' enabled; SLUG102BTOKEN pill + echo exactly once, SLUG102TOKEN pill still exactly 1.
      await closeSettings()
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Kodama', exact: true }).first()).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      const pillBBefore = await userPillCount(page, TOKEN_B)
      const echoBBefore = countInTranscript(await transcriptText(), echoFor(TOKEN_B))
      expect(pillBBefore).toBe(0)
      expect(echoBBefore).toBe(0)
      await kodamaComposer.fill(TOKEN_B)
      await kodamaComposer.press('Enter')
      // Poll the pill delta before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => (await userPillCount(page, TOKEN_B)) - pillBBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), echoFor(TOKEN_B)) - echoBBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      // 5. Reload the page; re-read sidebar, default-open conversation, and (reopen 設定) Kodama's slug cell. After reload: main slot still 'メイン Kodama', default-open agent is Kodama with both token pills exactly once in order, slug cell still 'kodama-renamed' until the finally-restore polls it back to 'assistant'. CLEANUP in finally: restore slug to 'assistant' via the same detail flow and poll the table cell; never delete Kodama. If the restore poll fails, the test FAILS loudly - never pass silently on a renamed slug.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Kodama', exact: true }).first()).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => userPillCount(page, TOKEN_B), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), echoFor(TOKEN_A)), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), echoFor(TOKEN_B)), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      const transcriptAfterReload = await transcriptText()
      const positionA = transcriptAfterReload.indexOf(TOKEN_A)
      const positionB = transcriptAfterReload.indexOf(TOKEN_B)
      expect(positionA).toBeGreaterThanOrEqual(0)
      expect(positionA).toBeLessThan(positionB)
      await openAgentsSection()
      await pollSlugCell(RENAMED_SLUG)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Restore the slug even when an assertion above failed. The restore
      // outcome is recorded, not swallowed: the expect after this block
      // fails loudly when slugRestored is false (never pass silently on a
      // renamed slug). Never delete Kodama.
      try {
        await ensureSlugRestored()
        slugRestored = true
      } catch {
        slugRestored = false
      }
      await closeSettings().catch(() => {})
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: the finally restore
    // must have polled the agents-table slug cell back to 'assistant'.
    expect(slugRestored).toBe(true)
  })
})
