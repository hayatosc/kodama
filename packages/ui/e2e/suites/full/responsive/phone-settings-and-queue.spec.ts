import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  namedComposerVisible,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_A = 'PHONE47A'
const TOKEN_B = 'PHONE47B'

test.describe.serial('§2 Responsive layout (phone/tablet)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Phone settings full-screen sections, phone queue button, tablet drawer', async () => {
    const transcript = page.locator('[data-slot="transcript"]')
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      const agentNav = page.getByRole('navigation', { name: 'エージェント' })
      await page.getByRole('button', { name: '戻る', exact: true }).click()
      await expect(agentNav).toBeVisible()
      await agentNav.getByRole('button', { name: '設定', exact: true }).click()
      await expect(settingsDialog).toBeVisible()
      await expect(settingsNav).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeHidden()
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await expect(settingsDialog.getByRole('heading', { name: '使用量' })).toBeVisible()
      await expect(settingsNav).toBeHidden()
      const backToSections = settingsDialog.getByRole('button', { name: '設定の項目へ戻る' })
      await expect(backToSections).toBeVisible()
      await backToSections.click()
      await expect(settingsNav).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await agentNav
        .getByRole('button', { name: /Kodama/ })
        .first()
        .click()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()

      const callsBefore = (await fakeState()).calls.length
      const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
      const sheetGroup = page.locator('[aria-label="送信前のメッセージ"]')
      await page.setViewportSize({ width: 390, height: 844 })
      await fakeControl({ delayMs: 8000 })
      await expect(composer).toBeVisible()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.fill(TOKEN_B)
      const queueButton = sheetGroup.getByRole('button', { name: 'キューに追加', exact: true })
      await expect(queueButton).toBeVisible()
      await expect(page.getByText('Tab でキューに追加')).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      await queueButton.click()
      await fakeControl({ delayMs: 0 })
      await expect
        .poll(async () => userPillCount(page, TOKEN_B), { timeout: 120_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_B))).toHaveCount(1)
      await expect(composer).toHaveValue('')
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const callsA = newCalls.filter((c) => c.lastUserText === TOKEN_A)
      const callsB = newCalls.filter((c) => c.lastUserText === TOKEN_B)
      expect(callsA).toHaveLength(1)
      expect(callsB).toHaveLength(1)
      expect(callsA[0]?.status).toBe('completed')
      expect(callsB[0]?.status).toBe('completed')
      expect((callsB[0]?.id ?? 0) > (callsA[0]?.id ?? 0)).toBe(true)

      await page.setViewportSize({ width: 1100, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      await expect(conversation).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeHidden()
      const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
      await expect(drawer).toBeHidden()
      const detailsTrigger = conversation.getByRole('button', { name: '詳細', exact: true })
      await expect(detailsTrigger).toBeVisible()
      await detailsTrigger.click()
      await expect(drawer).toBeVisible()
      await expect(drawer.getByRole('tablist', { name: '表示する内容' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeVisible()
      await expect(composer).toBeVisible()
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
      if (await drawer.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(drawer)
          .toBeHidden()
          .catch(() => {})
      }
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await waitIdle(page).catch(() => {})
    }
  })
})
