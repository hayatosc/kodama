import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''

    try {
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(memoryPanel.getByRole('switch', { name: '会話中の記憶の保存' })).toBeChecked()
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
