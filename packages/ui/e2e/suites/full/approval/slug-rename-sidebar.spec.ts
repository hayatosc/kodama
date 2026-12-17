import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe93'
const RENAMED_SLUG = 'probe93renamed'
const DISPLAY_NAME = 'Probe93'
const MESSAGE = '[e2e:create] Probe93 | probe93'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'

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

  test('Probe-agent slug rename does not disturb sidebar main/section derivation', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const agentsSectionHeading = sidebarNav.getByRole('heading', {
      name: 'エージェント',
      exact: true,
    })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const nameBox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugBox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const changeButton = settingsDialog.getByRole('button', { name: '変更', exact: true })
    const backButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
      exact: true,
    })
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let deleted = false

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    const openConversation = async (button: typeof probeSidebarButton): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    const openProbeDetail = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      if (await agentsRegion.isVisible().catch(() => false)) {
        await agentsRegion.getByRole('link', { name: DISPLAY_NAME, exact: true }).first().click()
      }
      await expect(slugBox).toBeVisible({ timeout: 30_000 })
      await expect(nameBox).toHaveValue(DISPLAY_NAME)
      await expect(
        settingsDialog.getByRole('heading', { name: DISPLAY_NAME, exact: true }),
      ).toBeVisible()
    }
    const renameProbeSlug = async (bySlug: string): Promise<void> => {
      await openProbeDetail()
      await slugBox.fill(bySlug)
      await expect(changeButton).toBeEnabled({ timeout: 30_000 })
      await changeButton.click()
      await expect(
        dialogNotifications.getByText('名前とスラッグを変更しました').first(),
      ).toBeVisible({ timeout: 30_000 })
      await expect(slugBox).toHaveValue(bySlug)
      await expect(changeButton).toBeDisabled()
      await backButton.click()
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(
          async () => {
            const text = (
              (await probeRow
                .getByRole('cell')
                .nth(0)
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            if (!text.includes(bySlug)) return ''
            if (bySlug === SLUG && text.includes(RENAMED_SLUG)) return ''
            return text
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('cell').nth(0)).toContainText('assistant')
    }
    const ensureSlugRestored = async (): Promise<void> => {
      await openProbeDetail()
      const current = await slugBox.inputValue().catch(() => '')
      if (current !== SLUG) {
        await renameProbeSlug(SLUG)
        return
      }
      if (await backButton.isVisible().catch(() => false)) {
        await backButton.click()
      }
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
    }
    const deleteProbe93 = async (): Promise<void> => {
      await openAgentsSection()
      if ((await probeRow.count().catch(() => 0)) === 0) {
        deleted = true
        return
      }
      const initialText = (
        (await probeRow
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
      if (initialText.includes('削除待ち')) {
        deleted = true
        return
      }
      await probeRow.getByRole('button', { name: '削除', exact: true }).first().click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expect
        .poll(
          async () => {
            if ((await probeRow.count().catch(() => 0)) === 0) return 'gone'
            const text = (
              (await probeRow
                .first()
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            return text.includes('削除待ち') && text.includes('に削除') ? text : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      deleted = true
    }

    try {
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "Probe93"')
      await expect(card.locator('pre')).toContainText('"slug": "probe93"')
      await expect(approveButton).toBeEnabled()
      const approvalEchoesBefore = countInTranscript(
        (await transcript.textContent().catch(() => '')) ?? '',
        'fake-answer[[Event source=approval (create_agent)]',
      )
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(
          async () =>
            countInTranscript(
              (await transcript.textContent().catch(() => '')) ?? '',
              'fake-answer[[Event source=approval (create_agent)]',
            ) - approvalEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(agentsSectionHeading).toBeVisible()
      await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
      await renameProbeSlug(RENAMED_SLUG)

      await closeSettings()
      await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(agentsSectionHeading).toBeVisible()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText(DISPLAY_NAME)
      await expect(probeSidebarButton).toContainText('稼働中')
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'Probe93 との会話' })).toBeVisible()
      await expect(
        page.getByRole('heading', { name: DISPLAY_NAME, exact: true }).first(),
      ).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await renameProbeSlug(SLUG)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        await ensureSlugRestored()
      } catch {}
      try {
        await deleteProbe93()
      } catch {
        deleted = false
      }
      try {
        if ((await card.count().catch(() => 0)) > 0) {
          await closeSettings()
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
        await closeSettings()
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(deleted).toBe(true)
    await expect
      .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
      .toBe(0)
    await expect(agentsSectionHeading).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
    await expect(kodamaSidebarButton).toContainText('メイン')
    await expect(card).toHaveCount(0)
  })
})
