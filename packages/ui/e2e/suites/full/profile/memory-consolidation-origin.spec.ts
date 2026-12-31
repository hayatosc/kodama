import { expect, test, type Page } from '@playwright/test'
import {
  dispatchConsolidation,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'CONSOL109TOKEN'
const FIRST_CONTENT = 'CONSOL109TOKEN alpha fact'
const DUPLICATE_CONTENT = 'CONSOL109TOKEN alpha fact duplicate'
const MERGED_CONTENT = 'CONSOL109TOKEN alpha fact merged'
const CONSOLIDATE_PREFIX = 'Job: consolidate scope agent:'

test.describe.serial('2. 7. Profile panel - memory consolidation via scheduled dispatch', () => {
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

  test('MEMORY ORIGIN 整理から via scheduled dispatch + fake-consolidated-memory (unblocks 101)', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const rememberSwitch = memoryPanel.getByRole('switch', { name: '会話中の記憶の保存' })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const memoryRowTexts = async (): Promise<string[]> => {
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
    const tokenRowTexts = async (): Promise<string[]> =>
      (await memoryRowTexts()).filter((text) => text.includes(TOKEN))
    const openMemoryTab = async (): Promise<void> => {
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await expect(searchBox).toBeVisible()
    }
    const waitForSeedRow = async (content: string): Promise<void> => {
      await expect
        .poll(
          async () =>
            (await tokenRowTexts()).some(
              (text) =>
                text.includes(content) && text.includes('依頼から') && text.includes('事実'),
            ),
          { timeout: 120_000, intervals: [500] },
        )
        .toBe(true)
    }
    const seedRemember = async (content: string): Promise<void> => {
      const before = await transcriptText()
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoNeedle = 'fake-answer[[e2e:remember] [fact] ' + content
      await composer.fill('[e2e:remember] [fact] ' + content)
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
            countInTranscript(await transcriptText(), echoNeedle) -
            countInTranscript(before, echoNeedle),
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
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      await openMemoryTab()
      await waitForSeedRow(content)
      const row = memoryPanel.locator('li').filter({ hasText: content }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('依頼から')
      await expect(row).toContainText(content)
      const rowText = (await row.textContent().catch(() => '')) ?? ''
      expect(rowText.includes('[fact]')).toBe(false)
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
    }
    const assertMergedRow = async (): Promise<string> => {
      const mergedRows = memoryPanel.locator('li').filter({ hasText: MERGED_CONTENT })
      await expect(mergedRows).toHaveCount(1)
      const mergedRow = mergedRows.first()
      await expect(mergedRow).toBeVisible()
      await expect(mergedRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(mergedRow).toContainText('整理から')
      await expect(mergedRow).toContainText(MERGED_CONTENT)
      await expect(memoryPanel.locator('li').filter({ hasText: DUPLICATE_CONTENT })).toHaveCount(0)
      return ((await mergedRow.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()
    }

    try {
      const priorConsolidate = (await fakeState()).calls.filter((call) =>
        call.lastUserText.includes('Job: consolidate'),
      )
      expect(priorConsolidate).toHaveLength(0)
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(rememberSwitch).toBeChecked()
      await expect(rememberSwitch).toBeEnabled()
      await seedRemember(FIRST_CONTENT)
      await seedRemember(DUPLICATE_CONTENT)

      await waitIdle(page)
      const dispatch = await dispatchConsolidation()
      test.info().annotations.push({
        type: 'dispatch-109',
        description: JSON.stringify(dispatch),
      })

      await expect
        .poll(
          async () => {
            const calls = (await fakeState().catch(() => null))?.calls ?? []
            const consolidateCalls = calls.filter((call) =>
              call.lastUserText.includes(CONSOLIDATE_PREFIX),
            )
            const step0 = consolidateCalls.some(
              (call) =>
                call.step === 0 && call.kind === 'tool' && call.toolNames.includes('list_records'),
            )
            const step1 = consolidateCalls.some(
              (call) =>
                call.step === 1 &&
                call.kind === 'tool' &&
                call.toolNames.includes('memory_supersede'),
            )
            const step2 = consolidateCalls.some((call) => call.step === 2 && call.kind === 'text')
            const allPrefix =
              consolidateCalls.length > 0 &&
              consolidateCalls.every((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
            return step0 && step1 && step2 && allPrefix ? 'found' : ''
          },
          { timeout: 120_000, intervals: [500] },
        )
        .toBe('found')
      const consolidateCalls = (await fakeState()).calls.filter((call) =>
        call.lastUserText.includes(CONSOLIDATE_PREFIX),
      )
      test.info().annotations.push({
        type: 'consolidate-calls-109',
        description: consolidateCalls
          .map((call) => 'id=' + call.id + ' step=' + call.step + ' kind=' + call.kind)
          .join('; '),
      })
      await waitIdle(page)

      await openMemoryTab()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect
        .poll(
          async () =>
            (await tokenRowTexts()).some(
              (text) =>
                text.includes(MERGED_CONTENT) && text.includes('整理から') && text.includes('事実'),
            ),
          { timeout: 120_000, intervals: [500] },
        )
        .toBe(true)
      const mergedTextBeforeReload = await assertMergedRow()
      test.info().annotations.push({
        type: 'merged-row-109',
        description: mergedTextBeforeReload,
      })
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await openMemoryTab()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      const mergedTextAfterReload = await assertMergedRow()
      test.info().annotations.push({
        type: 'merged-row-after-reload-109',
        description: mergedTextAfterReload,
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })

  test('A memory can be corrected and deleted from the panel', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    await panel.getByRole('tab', { name: '記憶' }).click()
    const rows = panel
      .getByRole('tabpanel', { name: '記憶' })
      .getByRole('listitem')
      .filter({ hasText: MERGED_CONTENT })
    await expect(rows).toHaveCount(1)
    await rows.getByRole('button', { name: 'この記憶を編集' }).click()
    const field = panel.getByRole('textbox', { name: '記憶の内容' })
    await expect(field).toBeFocused()
    await field.fill(`${MERGED_CONTENT} corrected`)
    await panel.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('記憶を直しました')).toBeVisible()
    await expect(rows).toContainText(`${MERGED_CONTENT} corrected`)
    await rows.getByRole('button', { name: 'この記憶を削除' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).click()
    await expect(page.getByText('記憶を削除しました')).toBeVisible()
    await expect(rows).toHaveCount(0)
    await page.reload()
    await waitTranscriptLoaded(page)
    await panel.getByRole('tab', { name: '記憶' }).click()
    await expect(panel.getByRole('switch', { name: '会話中の記憶の保存' })).toBeVisible()
    await expect(panel.getByText('読み込んでいます…')).toHaveCount(0)
    await expect(rows).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })
})
