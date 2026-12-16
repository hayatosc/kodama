/**
 * Memory tools via fake task_write/remember (exploratory materialization) (§5/§7, §11).
 *
 * Generator probe verified: in the ツール tab both task_write and remember are
 * locked on (switch checked+disabled, policy select enabled at 許可） and are
 * never toggled here. '[e2e:task] MEMTASK65 body' emits task_write at step 0
 * and completes with 結果 JSON {"status":"applied",...}; '[e2e:remember]
 * Prefer tabs MEMREM65' emits remember at step 0 and completes with a 結果
 * text starting 'accepted (job' (enqueue receipt only). No approval cards.
 * This file never claims scenario 27 (or 66) coverage from those tool rows.
 *
 * Code evidence (divergence note): task_write writes task_progress only;
 * memories() reads memory_records only (listScopeMemories) — a task row in
 * the 記憶 tab is NOT expected. The probe observed the 記憶 tab staying
 * 'まだ何も覚えていません' after the sends (neither MEMTASK65 nor MEMREM65):
 * remember only enqueues a Memory-agent job, and materialization needs that
 * agent's model turn (SPEC §11). Since fake-curated-memory landed
 * (scenario 84), that Memory-agent turn emits memory_write and the record
 * materializes without alarm timing, so part (b) polls bounded (60s) and
 * asserts the §7 shape/search directly, with no fixme fallback. Standalone under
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
const TASK_TOKEN = 'MEMTASK65'
const TASK_MESSAGE = '[e2e:task] MEMTASK65 body'
const REMEMBER_TOKEN = 'MEMREM65'
const REMEMBER_MESSAGE = '[e2e:remember] Prefer tabs MEMREM65'

test.describe.serial('B. Memory and scheduled reservations', () => {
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

  test('Memory tools via fake task_write/remember (exploratory materialization)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const transcript = page.locator('[data-slot="transcript"]')
    const switchFor = (tool: string) => toolsPanel.getByRole('switch', { name: tool, exact: true })
    const selectFor = (tool: string) =>
      toolsPanel.getByRole('combobox', { name: tool + ' の方針', exact: true })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''

    try {
      // 1. Fresh seeded stack + fake-memory ([e2e:task] -> task_write{slug,title,status,summary,body}; [e2e:remember] -> remember{content}; Appendix 82). Tools locked on (probe: switches checked+disabled, policy 許可). Send '[e2e:task] MEMTASK65 body' and '[e2e:remember] Prefer tabs MEMREM65', waitIdle each.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
      // Locked on in-session (verify only, never toggle): checked+disabled
      // switches with enabled 許可 selects for both memory tools.
      for (const tool of ['task_write', 'remember']) {
        await expect(switchFor(tool)).toBeChecked()
        await expect(switchFor(tool)).toBeDisabled()
        await expect(selectFor(tool)).toBeEnabled()
        await expect(selectFor(tool)).toHaveValue('allow')
      }

      // --- task_write send: poll the token-scoped pill before waitIdle ---
      const taskPillsBefore = await userPillCount(page, TASK_TOKEN)
      const taskEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:task] MEMTASK65',
      )
      const taskResultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(TASK_MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TASK_TOKEN)) - taskPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[[e2e:task] MEMTASK65') -
            taskEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '結果') - taskResultsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, TASK_TOKEN)).toBe(taskPillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      const taskRow = transcript.locator('details').filter({ hasText: 'task_write' }).last()
      await expect(taskRow).toBeVisible()
      await expect(taskRow.locator('summary').first()).toContainText('task_write')
      // The native <details> row is closed by default, so 結果 stays hidden
      // until the summary is expanded (scenario 06/67 technique).
      await taskRow.locator('summary').first().click()
      await expect(taskRow.getByText('結果', { exact: true }).first()).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = ((await taskRow.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ')
            return text.includes('"status":"applied"') ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      const taskRowText = (await taskRow.textContent().catch(() => '')) ?? ''
      expect(taskRowText.includes('失敗')).toBe(false)
      await expect(taskRow.getByText('失敗')).toHaveCount(0)

      // --- remember send: poll the token-scoped pill before waitIdle ---
      const rememberPillsBefore = await userPillCount(page, REMEMBER_TOKEN)
      const rememberEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:remember] Prefer tabs MEMREM65',
      )
      const rememberResultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(REMEMBER_MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, REMEMBER_TOKEN)) - rememberPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(
              await transcriptText(),
              'fake-answer[[e2e:remember] Prefer tabs MEMREM65',
            ) - rememberEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), '結果') - rememberResultsBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, REMEMBER_TOKEN)).toBe(rememberPillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      const rememberRow = transcript.locator('details').filter({ hasText: 'remember' }).last()
      await expect(rememberRow).toBeVisible()
      await expect(rememberRow.locator('summary').first()).toContainText('accepted (job')
      await rememberRow.locator('summary').first().click()
      await expect(rememberRow.getByText('結果', { exact: true }).first()).toBeVisible()
      // Result text starts 'accepted (job' (enqueue receipt only — probe:
      // 'accepted (job b2b02667…)' as the full result, no JSON payload).
      // textContent may join 結果/コピー/result without whitespace, so strip
      // the optional copy-button word before the starts-with check.
      await expect
        .poll(
          async () => {
            const text = ((await rememberRow.textContent().catch(() => '')) ?? '').replace(
              /\s+/g,
              ' ',
            )
            const at = text.lastIndexOf('結果')
            if (at < 0) return ''
            let rest = text.slice(at + '結果'.length).trim()
            if (rest.startsWith('コピー')) rest = rest.slice('コピー'.length).trim()
            return rest
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toMatch(/^accepted \(job /)
      const rememberRowText = (await rememberRow.textContent().catch(() => '')) ?? ''
      expect(rememberRowText.includes('失敗')).toBe(false)
      await expect(rememberRow.getByText('失敗')).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test('Memory materialization in 記憶 tab via fake-curated memory_write (84)', async () => {
    test.setTimeout(600_000)
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    // Depends on the serial tool-row test above having sent the remember.
    // The fixture now materializes that enqueue through fake-curated
    // memory_write (scenario 84 unblocks 65b; supervisor-verified under the
    // full-suite config), so this block asserts the §7 row directly with a
    // bounded 60s poll and no fixme fallback. It still never passes on tool
    // rows alone and never claims scenario 27/66 coverage (84/85 own those).
    try {
      // 2. Open 記憶 tab; bounded poll (60s) for MEMREM65 row. Materialization is fixture-driven (fake-curated memory_write, scenario 84); do not wait idle+10min extraction (section 11 timing out of scope).
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await expect(searchBox).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = (await memoryPanel.textContent().catch(() => '')) ?? ''
            return text.includes(REMEMBER_TOKEN)
          },
          { timeout: 60_000, intervals: [500] },
        )
        .toBe(true)
      // Row shape §7: kind badge (no [kind] marker in the part (a) send, so
      // the fixture default kind is fact) + origin + M/D + body.
      const row = memoryPanel.locator('li').filter({ hasText: REMEMBER_TOKEN }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText(REMEMBER_TOKEN)
      await expect(row).toContainText('依頼から')
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
      await expect(row.locator('time').first()).toBeVisible()
      // Read-only: no edit/delete controls in the memory panel (§7).
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      // Search case-insensitive: lowercase token still hits the row once.
      await searchBox.fill('memrem65')
      await expect(searchBox).toHaveValue('memrem65')
      await expect(memoryPanel.locator('li').filter({ hasText: REMEMBER_TOKEN })).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(memoryPanel.getByText('表示中の記憶に一致するものがありません')).toHaveCount(0)
      // No-match over a non-empty loaded set shows the exact §7 text.
      await searchBox.fill('zzzmem65nomatch')
      await expect(searchBox).toHaveValue('zzzmem65nomatch')
      await expect(
        memoryPanel.getByText('表示中の記憶に一致するものがありません').first(),
      ).toBeVisible()
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      await expect(row).toBeVisible()
      await expect(memoryPanel.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
