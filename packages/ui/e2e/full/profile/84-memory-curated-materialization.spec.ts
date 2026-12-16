/**
 * Memory record materializes via fake-curated memory_write (65b unblocked) (§7).
 *
 * Spike (generator session): one '[e2e:remember] [instruction] Prefer tabs
 * CUR84TOKEN' send; fake __state showed the Memory-agent step-0 call with
 * toolNames containing memory_write completing with kind 'tool', the working
 * legs finished in <1s, and the 記憶 row '指示 依頼から · 12/11 Prefer tabs
 * CUR84TOKEN' appeared within a 4.5s poll after opening the tab (L <= 10s gate
 * passes; single-write is used, no multi-write fallback). The [instruction]
 * marker is fixture syntax only and must never reach the stored record.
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

const TOKEN = 'CUR84TOKEN'
const MESSAGE = '[e2e:remember] [instruction] Prefer tabs CUR84TOKEN'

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

  test('Memory record materializes via fake-curated memory_write (65b unblocked)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const switchFor = (tool: string) => toolsPanel.getByRole('switch', { name: tool, exact: true })
    const selectFor = (tool: string) =>
      toolsPanel.getByRole('combobox', { name: tool + ' の方針', exact: true })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''

    try {
      // 1. Spike gate first (generator, once): implement fake-curated-memory per Appendix 95 in e2e/fake-provider.ts only (detect Memory-agent requests by tools list containing memory_write at step 0, parse the Candidate JSON from jobPrompt, emit one memory_write). Verify with ONE [e2e:remember] send and measure latency L from send to the record appearing in the 記憶 tab. Proceed only if L <= 10s; if the tools shape differs from the spec, log the raw request-tool names (new __state toolNames field) and adapt detection before writing scenario assertions.
      // Generator spike evidence is in the module header; the fakeState poll after the send below re-checks the curator discriminator (toolNames contains memory_write, kind 'tool') inside this test instead of claiming coverage from tool rows alone.

      // 2. Fresh seeded full-suite stack (playwright.config.ts (KODAMA_E2E_SUITE=full)). Verify baseline in ツール tab: remember and task_write switches checked+disabled, policy 許可 (65 parity; never toggle locked tools). Send '[e2e:remember] [instruction] Prefer tabs CUR84TOKEN' from Kodama; poll the CUR84TOKEN user pill delta, then waitIdle. The [instruction] marker is fixture syntax consumed by fake-curated-memory and must never reach the stored record.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
      for (const tool of ['remember', 'task_write']) {
        await expect(switchFor(tool)).toBeChecked()
        await expect(switchFor(tool)).toBeDisabled()
        await expect(selectFor(tool)).toBeEnabled()
        await expect(selectFor(tool)).toHaveValue('allow')
      }
      const callsBefore = (await fakeState()).calls.length
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:remember] [instruction] Prefer tabs CUR84TOKEN',
      )
      const resultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - pillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(
              await transcriptText(),
              'fake-answer[[e2e:remember] [instruction] Prefer tabs CUR84TOKEN',
            ) - echoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '結果') - resultsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      const rememberRow = transcript.locator('details').filter({ hasText: 'remember' }).last()
      await expect(rememberRow).toBeVisible()
      await expect(rememberRow.locator('summary').first()).toContainText('accepted (job')
      await rememberRow.locator('summary').first().click()
      await expect(rememberRow.getByText('結果', { exact: true }).first()).toBeVisible()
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
      await expect(rememberRow.getByText('失敗')).toHaveCount(0)
      // Spike-gate detection evidence: a curator step-0 call in this send's
      // fakeState slice offered memory_write and answered with a tool call
      // for the CUR84TOKEN remember job (never fake-pass from tool rows alone).
      await expect
        .poll(
          async () => {
            const slice = (await fakeState().catch(() => null))?.calls.slice(callsBefore) ?? []
            return slice.some(
              (call) =>
                call.toolNames.includes('memory_write') &&
                call.kind === 'tool' &&
                call.step === 0 &&
                call.lastUserText.includes('Job: remember,') &&
                call.lastUserText.includes(TOKEN),
            )
              ? 'found'
              : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe('found')

      // 3. Open 記憶 tab and bounded-poll for the CUR84TOKEN row (bound: max(60s, 10x spike L), intervals 500ms; reopening the tab or one page reload is allowed inside the poll to force an operations recount if the live refresh lags).
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await expect(searchBox).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = (await memoryPanel.textContent().catch(() => '')) ?? ''
            return text.includes(TOKEN)
          },
          { timeout: 60_000, intervals: [500] },
        )
        .toBe(true)
      const row = memoryPanel.locator('li').filter({ hasText: TOKEN }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText('指示', { exact: true })).toBeVisible()
      await expect(row).toContainText('依頼から')
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
      await expect(row.locator('time').first()).toBeVisible()
      await expect(row).toContainText('Prefer tabs CUR84TOKEN')
      const rowText = (await row.textContent().catch(() => '')) ?? ''
      expect(rowText.includes('[instruction]')).toBe(false)
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)

      // 4. Search the loaded set: fill 記憶を検索 with lowercase 'cur84token', then 'zzz-cur84-nomatch', then clear. Poll aria/value between fills.
      await searchBox.fill('cur84token')
      await expect(searchBox).toHaveValue('cur84token')
      await expect(memoryPanel.locator('li').filter({ hasText: TOKEN })).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(memoryPanel.getByText('表示中の記憶に一致するものがありません')).toHaveCount(0)
      await searchBox.fill('zzz-cur84-nomatch')
      await expect(searchBox).toHaveValue('zzz-cur84-nomatch')
      await expect(
        memoryPanel.getByText('表示中の記憶に一致するものがありません').first(),
      ).toBeVisible()
      await expect(memoryPanel.locator('li').filter({ hasText: TOKEN })).toHaveCount(0)
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      await expect(row).toBeVisible()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
