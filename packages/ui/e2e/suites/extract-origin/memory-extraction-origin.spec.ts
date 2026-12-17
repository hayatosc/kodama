import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const TOKEN = 'EXTRACT117TOKEN'
const MESSAGE = 'Remember this fact EXTRACT117TOKEN: the deploy window is Friday'
const NO_MATCH_TEXT = '表示中の記憶に一致するものがありません'
const NOMATCH_SEARCH = 'zzz-extract117-nomatch'

test.describe.serial('7. Profile panel - memory extraction origin (idle-delay seam)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000)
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

  test('117 MEMORY ORIGIN 会話から via extraction idle-delay seam + fake-extract scripting (unblocks 100/111)', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const tokenRow = memoryPanel.locator('li').filter({ hasText: MESSAGE })
    const row = tokenRow.first()
    const extractStep0ToolCalls = async () => {
      const state = await fakeState().catch(() => null)
      if (state === null) return []
      return state.calls.filter(
        (call) =>
          call.lastUserText.includes('Job: extract,') &&
          call.step === 0 &&
          call.kind === 'tool' &&
          call.toolNames.includes('read_entries'),
      )
    }

    try {
      await memoryTab.click()
      await expect(memoryPanel.getByRole('switch', { name: '会話中の記憶の保存' })).toBeChecked()
      expect(await extractStep0ToolCalls()).toHaveLength(0)

      const pillsBefore = await userPillCount(page, TOKEN)
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(pillsBefore + 1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await expect(composer).toBeEnabled()
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)

      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      const pollStart = Date.now()
      try {
        await expect
          .poll(async () => tokenRow.count(), { timeout: 30_000, intervals: [500] })
          .toBe(1)
      } catch {
        await page.reload()
        await waitTranscriptLoaded(page)
        await memoryTab.click()
        await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
        await searchBox.fill(TOKEN)
        await expect(searchBox).toHaveValue(TOKEN)
        const remainingMs = Math.max(120_000 - (Date.now() - pollStart), 1_000)
        await expect
          .poll(async () => tokenRow.count(), { timeout: remainingMs, intervals: [500] })
          .toBe(1)
      }
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('会話から')
      await expect(row).not.toContainText('依頼から')
      await expect(row).toContainText(MESSAGE)
      await expect(row.locator('time').first()).toBeVisible()
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)

      await expect
        .poll(async () => (await extractStep0ToolCalls()).length, {
          timeout: 120_000,
          intervals: [500],
        })
        .toBe(1)
      const extractCalls = ((await fakeState().catch(() => null))?.calls ?? []).filter((call) =>
        call.lastUserText.includes('Job: extract,'),
      )
      test.info().annotations.push({
        type: '117-extract-fake-state',
        description:
          'extract calls=' +
          extractCalls
            .map(
              (call) =>
                'id=' + String(call.id) + ' step=' + String(call.step) + ' kind=' + call.kind,
            )
            .join('; '),
      })
      expect(extractCalls.filter((call) => call.step === 0 && call.kind === 'tool')).toHaveLength(1)
      expect(await extractStep0ToolCalls()).toHaveLength(1)

      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      await searchBox.fill(NOMATCH_SEARCH)
      await expect(searchBox).toHaveValue(NOMATCH_SEARCH)
      await expect(memoryPanel.getByText(NO_MATCH_TEXT).first()).toBeVisible()
      await expect(memoryPanel.locator('li').filter({ hasText: TOKEN })).toHaveCount(0)
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('会話から')
      await expect(row).toContainText(MESSAGE)
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })
})
