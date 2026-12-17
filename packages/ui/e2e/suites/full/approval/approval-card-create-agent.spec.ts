import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe56'
const DISPLAY_NAME = 'ProbeFiftySix'
const MESSAGE = '[e2e:create] ProbeFiftySix | probe56 | You are a probe.'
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

  test('Approval card appears for create_agent (ask policy)', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const toolsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: 'できること' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const createSwitch = toolsPanel.getByRole('switch', {
      name: 'エージェントの作成',
      exact: true,
    })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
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
    let cleaned = false

    try {
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(createSwitch).toBeChecked({ timeout: 30_000 })
      await expect(toolsPanel.getByRole('radio', { name: '重要な操作のみ確認する' })).toBeChecked()
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(composer).toBeEnabled()
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + MESSAGE + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText(
        'Tool create_agent requires operator approval before execution.',
      )
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.getByRole('radio', { name: /^標準/ })).toBeChecked()
      await card.getByRole('radio', { name: /^ウェブのみ/ }).check()
      const argsPre = card.locator('pre')
      await expect(argsPre).toBeVisible()
      await expect(argsPre).toContainText('"displayName": "ProbeFiftySix"')
      await expect(argsPre).toContainText('"slug": "probe56"')
      await expect(argsPre).toContainText('"systemPrompt": "You are a probe."')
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
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      await expect(agentsTable.getByRole('row').filter({ hasText: 'assistant' })).toHaveCount(1)
      await expect(probeRow).toHaveCount(0)
      await expect(probeNameRow).toHaveCount(0)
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
          cleaned = true
        } else {
          cleaned = true
        }
      } catch {
        cleaned = false
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(cleaned).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
