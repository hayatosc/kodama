import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const transcript = page.locator('[data-slot="transcript"]')
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''

    try {
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(panel.getByRole('switch', { name: '会話中の記憶の保存' })).toBeChecked()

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
    try {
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
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      await searchBox.fill('memrem65')
      await expect(searchBox).toHaveValue('memrem65')
      await expect(memoryPanel.locator('li').filter({ hasText: REMEMBER_TOKEN })).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(memoryPanel.getByText('表示中の記憶に一致するものがありません')).toHaveCount(0)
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
