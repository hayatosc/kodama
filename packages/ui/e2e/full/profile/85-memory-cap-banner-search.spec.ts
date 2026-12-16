/**
 * Memory cap banner and latest-50 search scope (66 unblocked) (§7).
 *
 * Spike/session evidence (generator): scenario 84's curator legs finished in
 * <1s (L <= 10s gate). Seeding 51 single-write '[e2e:remember] [<kind>]
 * Seed85-NNTOKEN marker' sends took ~1s each in a fast loop, but the 記憶
 * panel's operations snapshot only refreshes on the 30s periodic read (a
 * per-token panel poll measured ~15s/send, rejected). This file therefore
 * snapshots the banner between sends, forces at least 51 sends (so >=50
 * records are newer than the oldest seeded token in any serial position),
 * and reloads to force an operations recount once >=51 sends are done and
 * the snapshot shows no banner yet; a reload recount was session-verified
 * (~2.2s to banner + exactly the latest 50 rows, oldest token absent).
 * Single-write fits the 600s budget, so no multi-write fallback is used.
 * Seeding runs as step 1 of the single test so its timeout covers the loop.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const KINDS = ['fact', 'instruction', 'event', 'task'] as const
const BANNER = '最新の 50 件を表示しています。検索もこの範囲が対象です。'
const NO_MATCH = '表示中の記憶に一致するものがありません'

test.describe
  .serial('A. Memory materialization and cap via fake-curated memory_write (unblocks 65b/66)', () => {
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
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Memory cap banner and latest-50 search scope (66 unblocked)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const loadedRowTexts = async (): Promise<string[]> => {
      const rows = memoryPanel.locator('li')
      const count = await rows.count().catch(() => 0)
      const texts: string[] = []
      for (let index = 0; index < count; index += 1) {
        const text =
          (await rows
            .nth(index)
            .textContent()
            .catch(() => '')) ?? ''
        texts.push(text.replace(/\s+/g, ' ').trim())
      }
      return texts
    }
    const bannerSnapshot = async (): Promise<boolean> =>
      ((await memoryPanel.textContent().catch(() => '')) ?? '').includes(BANNER)
    const reopenMemoryTab = async (): Promise<void> => {
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(searchBox).toBeVisible()
    }
    const sendRemember = async (token: string, kind: string): Promise<void> => {
      const before = await transcriptText()
      const pillsBefore = await userPillCount(page, token)
      await composer.fill('[e2e:remember] [' + kind + '] ' + token + ' marker')
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, token)) - pillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(
              await transcriptText(),
              'fake-answer[[e2e:remember] [' + kind + '] ' + token,
            ) - countInTranscript(before, 'fake-answer[[e2e:remember] [' + kind + '] ' + token),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), '結果') - countInTranscript(before, '結果'),
          { timeout: 60_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, token)).toBe(pillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
    }

    try {
      // 1. Fresh seeded full-suite stack + fake-curated-memory (Appendix 95). Seeding top-up loop in beforeAll: while the 記憶 tab banner is absent and sends < 70, send '[e2e:remember] [<kind>] Seed85-<NN>TOKEN marker' with NN zero-padded ascending and kind cycling fact|instruction|event|task, waitIdle after each send (working turn), and poll the 記憶 tab between sends. Tokens are the assertion anchors: Seed85-01TOKEN is the oldest seeded here; later numbers are newer. This top-up design makes the scenario self-sufficient in any serial position (fresh stack or after 84/65 records exist) - never assert a global record count.
      const callsBeforeLoop = (await fakeState()).calls.length
      await expect(panel).toBeVisible()
      await reopenMemoryTab()
      const tokens: string[] = []
      let banner = false
      while (tokens.length < 70) {
        const next = tokens.length + 1
        const token = 'Seed85-' + String(next).padStart(2, '0') + 'TOKEN'
        const kind = KINDS[(next - 1) % KINDS.length] ?? 'fact'
        tokens.push(token)
        await sendRemember(token, kind)
        // Poll the 記憶 tab banner between sends as a snapshot read: the
        // panel's operations snapshot refreshes only periodically (30s), so
        // waiting for it per send would dominate the budget (session-measured
        // ~15s/send). Termination still requires the banner; once >=51 sends
        // guarantee >=50 newer records than the oldest seeded token, a reload
        // forces an operations recount instead of waiting for the period.
        banner = await bannerSnapshot()
        if (tokens.length >= 51 && banner) break
        if (tokens.length >= 51 && !banner) {
          await page.reload()
          await waitTranscriptLoaded(page)
          await waitIdle(page)
          await reopenMemoryTab()
          banner = await bannerSnapshot()
          if (banner) break
        }
      }
      expect(banner).toBe(true)
      expect(tokens.length).toBeGreaterThanOrEqual(51)
      const oldestToken = tokens[0] ?? ''
      const newestToken = tokens[tokens.length - 1] ?? ''
      // Detection evidence for the boundary tokens: curator step-0 calls in
      // this loop's fakeState slice offered memory_write and answered tool.
      await expect
        .poll(
          async () => {
            const slice = (await fakeState().catch(() => null))?.calls.slice(callsBeforeLoop) ?? []
            const curatedFor = (needle: string): boolean =>
              slice.some(
                (call) =>
                  call.toolNames.includes('memory_write') &&
                  call.kind === 'tool' &&
                  call.step === 0 &&
                  call.lastUserText.includes('Job: remember,') &&
                  call.lastUserText.includes(needle),
              )
            return curatedFor(oldestToken) && curatedFor(newestToken) ? 'found' : ''
          },
          { timeout: 30_000, intervals: [500] },
        )
        .toBe('found')

      // 2. Open 記憶 tab with seeded >=51 records. Assert banner and loaded-row shape, then search the oldest seeded token, the newest token (lowercase), a kind word, and a no-match string. Reload the page, reopen 記憶, and repeat the newest-token search.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await reopenMemoryTab()
      await expect
        .poll(async () => bannerSnapshot(), { timeout: 60_000, intervals: [500] })
        .toBe(true)
      await expect(memoryPanel.getByText(BANNER)).toBeVisible()
      await expect
        .poll(async () => (await loadedRowTexts()).some((text) => text.includes(newestToken)), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(true)
      const rowsBefore = await loadedRowTexts()
      expect(rowsBefore.length).toBeLessThanOrEqual(50)
      expect(rowsBefore.length).toBeGreaterThan(0)
      for (const rowText of rowsBefore) {
        expect(rowText).toMatch(/^(事実|指示|出来事|タスク) 依頼から · \d{1,2}\/\d{1,2} /)
        expect(rowText.includes('[')).toBe(false)
      }
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      const newestRow = memoryPanel.locator('li').filter({ hasText: newestToken }).first()
      await expect(newestRow).toBeVisible()
      await expect(newestRow).toContainText(newestToken + ' marker')
      // Oldest seeded token is outside the loaded latest-50 scope.
      await searchBox.fill(oldestToken)
      await expect(searchBox).toHaveValue(oldestToken)
      await expect(memoryPanel.locator('li').filter({ hasText: oldestToken })).toHaveCount(0)
      await expect(memoryPanel.getByText(NO_MATCH).first()).toBeVisible()
      // Newest token hits under a lowercase query (case-insensitive).
      await searchBox.fill(newestToken.toLowerCase())
      await expect(searchBox).toHaveValue(newestToken.toLowerCase())
      await expect(memoryPanel.locator('li').filter({ hasText: newestToken })).toHaveCount(1)
      await expect(newestRow).toBeVisible()
      await expect(memoryPanel.getByText(NO_MATCH)).toHaveCount(0)
      // Kind-word search returns only rows with that badge.
      await searchBox.fill('指示')
      await expect(searchBox).toHaveValue('指示')
      await expect
        .poll(async () => (await loadedRowTexts()).length, { timeout: 15_000, intervals: [250] })
        .toBeGreaterThan(0)
      const kindRows = await loadedRowTexts()
      expect(kindRows.length).toBeLessThanOrEqual(50)
      for (const rowText of kindRows) {
        expect(rowText.startsWith('指示')).toBe(true)
      }
      // No-match over the loaded set shows the exact text.
      await searchBox.fill('zzz-seed85-nomatch')
      await expect(searchBox).toHaveValue('zzz-seed85-nomatch')
      await expect(memoryPanel.getByText(NO_MATCH).first()).toBeVisible()
      await expect(memoryPanel.locator('li')).toHaveCount(0)
      // Clearing restores the loaded set in the captured order.
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      await expect
        .poll(async () => (await loadedRowTexts()).length, { timeout: 30_000, intervals: [250] })
        .toBe(rowsBefore.length)
      expect(await loadedRowTexts()).toEqual(rowsBefore)
      // Reload stability: same banner, same newest-token hit, same row order.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await reopenMemoryTab()
      await expect(memoryPanel.getByText(BANNER)).toBeVisible()
      await searchBox.fill(newestToken.toLowerCase())
      await expect(searchBox).toHaveValue(newestToken.toLowerCase())
      await expect(memoryPanel.locator('li').filter({ hasText: newestToken })).toHaveCount(1)
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      await expect
        .poll(async () => (await loadedRowTexts()).length, { timeout: 30_000, intervals: [250] })
        .toBe(rowsBefore.length)
      expect(await loadedRowTexts()).toEqual(rowsBefore)
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
