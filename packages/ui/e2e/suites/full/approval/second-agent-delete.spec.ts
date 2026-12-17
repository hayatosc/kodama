import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe62'
const DISPLAY_NAME = 'ProbeSixtyTwo'
const MESSAGE = '[e2e:create] ProbeSixtyTwo | probe62'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_HEADING = DISPLAY_NAME + ' を削除しますか？'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const PURGE_EXPLANATION = '以降の定期処理で、設定・記憶・履歴・ファイルを削除します。'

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

  test('Second-agent delete: 7-day wording, 削除待ち row, deleting detail', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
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
    const probeStatusCell = probeRow.getByRole('cell').nth(1)
    const kodamaStatusCell = kodamaRow.getByRole('cell').nth(1)
    const deleteTrigger = probeRow.getByRole('button', { name: '削除', exact: true }).first()
    const deleteDialog = page.getByRole('alertdialog').filter({ hasText: DELETE_HEADING })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    const probeLink = probeRow.getByRole('link', { name: DISPLAY_NAME, exact: true })
    let deleted = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const approvalEchoCount = async (): Promise<number> =>
      ((await transcript.textContent()) ?? '').split(
        'fake-answer[[Event source=approval (create_agent)]',
      ).length - 1
    const activeElementText = async (): Promise<string> =>
      page.evaluate(() => {
        const el = document.activeElement
        return el instanceof HTMLElement ? (el.textContent ?? '').trim() : ''
      })
    const expectDeletingRow = async (): Promise<void> => {
      await expect
        .poll(
          async () => {
            const text = ((await probeRow.textContent().catch(() => '')) ?? '').trim()
            return text.includes('削除待ち') && /\d{4}-\d{2}-\d{2} \d{2}:\d{2} に削除/.test(text)
              ? text
              : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
    }
    const deleteProbe62 = async (): Promise<void> => {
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
      await deleteTrigger.click()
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
      deleted = true
    }

    try {
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeSixtyTwo"')
      await expect(card.locator('pre')).toContainText('"slug": "probe62"')
      await expect(approveButton).toBeEnabled()
      await expect(denyButton).toBeEnabled()
      const approvalEchoesBefore = await approvalEchoCount()
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => (await approvalEchoCount()) - approvalEchoesBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await openAgentsSection()
      await expect.poll(async () => probeRow.count(), { timeout: 60_000, intervals: [250] }).toBe(1)
      await expect(probeStatusCell).toHaveText('稼働中')
      await expect(deleteTrigger).toBeVisible()
      await deleteTrigger.click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog.getByRole('heading', { name: DELETE_HEADING })).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
      await expect(deleteDialog).toBeHidden()
      await expect(probeStatusCell).toHaveText('稼働中')
      await expect(deleteTrigger).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('削除')
      await deleteTrigger.click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expectDeletingRow()
      deleted = true
      await expect(probeStatusCell).toContainText('削除待ち')
      await expect(probeRow.getByRole('button')).toHaveCount(0)
      await expect(kodamaStatusCell).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)

      await expect(probeLink).toBeVisible()
      await probeLink.click()
      await expect(
        settingsDialog.getByRole('heading', { name: DISPLAY_NAME, exact: true }),
      ).toBeVisible()
      await expect(settingsDialog.getByText('削除待ち', { exact: true }).first()).toBeVisible()
      await expect(settingsDialog.getByText('削除予定です', { exact: true }).first()).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = (await settingsDialog.textContent().catch(() => '')) ?? ''
            return text.includes(PURGE_EXPLANATION) && /\d{4}-\d{2}-\d{2} \d{2}:\d{2} /.test(text)
              ? text
              : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(settingsDialog.getByText(PURGE_EXPLANATION).first()).toBeVisible()
      for (const word of ['一時停止', 'アーカイブ', '削除', '再開', '復元']) {
        await expect(settingsDialog.getByRole('button', { name: word, exact: true })).toHaveCount(0)
      }
      await settingsDialog.getByRole('button', { name: 'エージェントの一覧へ戻る' }).click()
      await expect(agentsRegion).toBeVisible()
      await expectDeletingRow()
      await expect(kodamaStatusCell).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        if (!deleted) {
          await deleteProbe62()
        }
      } catch {
        deleted = false
      }
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
