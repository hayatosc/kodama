import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe58'
const DISPLAY_NAME = 'ProbeFiftyEight'
const MESSAGE = '[e2e:create] ProbeFiftyEight | probe58'
const HEADING = 'create_agent の実行に承認が必要です'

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

  test('Approval deny executes nothing', async () => {
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeading = card.getByRole('heading', { name: HEADING })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const probeNameRow = agentsTable.getByRole('row').filter({ hasText: DISPLAY_NAME })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const callsBefore = (await fakeState()).calls.length

    try {
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeFiftyEight"')
      await expect(card.locator('pre')).toContainText('"slug": "probe58"')
      await expect
        .poll(
          async () => {
            const text = ((await card.textContent().catch(() => '')) ?? '').trim()
            return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(denyButton).toBeEnabled()
      await expect(approveButton).toBeEnabled()
      const approvalEchoesBefore =
        ((await transcript.textContent()) ?? '').split(
          'fake-answer[[Event source=approval (create_agent)]',
        ).length - 1
      await denyButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return (
              text.split('fake-answer[[Event source=approval (create_agent)]').length -
              1 -
              approvalEchoesBefore
            )
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.includes('承認 から 1 件') &&
              text.includes('Operator denied deferred tool call') &&
              text.includes('Do NOT invoke create_agent')
              ? text
              : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + MESSAGE + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await expect(page.getByText('すでに拒否されています')).toHaveCount(0)
      await expect(page.getByText('すでに承認されています')).toHaveCount(0)
      await expect
        .poll(
          async () => {
            const state = await fakeState().catch(() => null)
            return state === null ? -1 : state.calls.slice(callsBefore).length
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(3)
      const slice = (await fakeState()).calls.slice(callsBefore)
      expect(slice.map((call) => call.kind)).toEqual(['tool', 'text', 'text'])
      expect(slice.map((call) => call.status)).toEqual(['completed', 'completed', 'completed'])
      const deniedText = slice[2]?.lastUserText ?? ''
      expect(deniedText).toContain('Operator denied deferred tool call')
      expect(deniedText).toContain('Do NOT invoke create_agent')

      await expect(kodamaSidebarButton).toContainText('メイン')
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      await expect(kodamaRow).toHaveCount(1)
      await expect
        .poll(async () => (await probeRow.count()) + (await probeSidebarButton.count()), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(0)
      await expect(probeNameRow).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if ((await card.count().catch(() => 0)) > 0) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
