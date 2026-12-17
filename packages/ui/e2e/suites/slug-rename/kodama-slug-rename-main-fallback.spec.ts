import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const TOKEN_A = 'SLUG102TOKEN'
const TOKEN_B = 'SLUG102BTOKEN'
const ORIGINAL_SLUG = 'assistant'
const RENAMED_SLUG = 'kodama-renamed'

test.describe.serial('8. Settings dialog - agents section (isolated slug-rename stack)', () => {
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
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('KODAMA SLUG-RENAME main fallback in isolated stack', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    const agentsSectionHeading = sidebarNav.getByRole('heading', {
      name: 'エージェント',
      exact: true,
    })
    const systemSectionHeading = sidebarNav.getByRole('heading', {
      name: 'システム',
      exact: true,
    })
    const mainButton = page.getByRole('button', { name: /^メイン Kodama/ }).first()
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'Kodama' })
    const settingsMemoryRow = agentsTable.getByRole('row').filter({ hasText: 'Memory agent' })
    const nameBox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugBox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const changeButton = settingsDialog.getByRole('button', { name: '変更', exact: true })
    const backButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
      exact: true,
    })
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    let slugRestored = false

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const echoFor = (token: string): string => 'fake-answer[' + token + ']'
    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
      await expect(agentsTable).toBeVisible()
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    const pollSlugCell = async (bySlug: string): Promise<void> => {
      const otherSlug = bySlug === ORIGINAL_SLUG ? RENAMED_SLUG : ORIGINAL_SLUG
      await expect
        .poll(
          async () => {
            const text = (
              (await kodamaRow
                .getByRole('cell')
                .nth(0)
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            if (!text.includes(bySlug) || text.includes(otherSlug)) return ''
            if (!text.includes('Kodama')) return ''
            return text
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible()
    }
    const openKodamaDetail = async (): Promise<void> => {
      await openAgentsSection()
      await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).first().click()
      await expect(slugBox).toBeVisible({ timeout: 30_000 })
      await expect(nameBox).toHaveValue('Kodama')
      await expect(
        settingsDialog.getByRole('heading', { name: 'Kodama', exact: true }),
      ).toBeVisible()
    }
    const renameKodamaSlug = async (bySlug: string): Promise<void> => {
      await openKodamaDetail()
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
      await pollSlugCell(bySlug)
    }
    const ensureSlugRestored = async (): Promise<void> => {
      await openAgentsSection()
      const text = (
        (await kodamaRow
          .getByRole('cell')
          .nth(0)
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
      if (text.includes(ORIGINAL_SLUG) && !text.includes(RENAMED_SLUG)) {
        await expect(kodamaRow.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible()
        return
      }
      await renameKodamaSlug(ORIGINAL_SLUG)
    }

    try {
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await openAgentsSection()
      await expect(kodamaRow).toHaveCount(1)
      await pollSlugCell(ORIGINAL_SLUG)
      await expect(
        settingsMemoryRow.getByRole('link', { name: 'Memory agent', exact: true }),
      ).toBeVisible()
      await closeSettings()
      const pillABefore = await userPillCount(page, TOKEN_A)
      const echoABefore = countInTranscript(await transcriptText(), echoFor(TOKEN_A))
      expect(pillABefore).toBe(0)
      expect(echoABefore).toBe(0)
      await kodamaComposer.fill(TOKEN_A)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN_A)) - pillABefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), echoFor(TOKEN_A)) - echoABefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(countInTranscript(await transcriptText(), echoFor(TOKEN_A))).toBe(1)

      await renameKodamaSlug(RENAMED_SLUG)

      await closeSettings()
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Kodama', exact: true }).first()).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      const pillBBefore = await userPillCount(page, TOKEN_B)
      const echoBBefore = countInTranscript(await transcriptText(), echoFor(TOKEN_B))
      expect(pillBBefore).toBe(0)
      expect(echoBBefore).toBe(0)
      await kodamaComposer.fill(TOKEN_B)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN_B)) - pillBBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), echoFor(TOKEN_B)) - echoBBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(mainButton).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await expect(agentsSectionHeading).toHaveCount(0)
      await expect(systemSectionHeading).toBeVisible()
      await expect(memorySidebarButton.first()).toBeVisible()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Kodama', exact: true }).first()).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => userPillCount(page, TOKEN_B), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), echoFor(TOKEN_A)), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), echoFor(TOKEN_B)), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      const transcriptAfterReload = await transcriptText()
      const positionA = transcriptAfterReload.indexOf(TOKEN_A)
      const positionB = transcriptAfterReload.indexOf(TOKEN_B)
      expect(positionA).toBeGreaterThanOrEqual(0)
      expect(positionA).toBeLessThan(positionB)
      await openAgentsSection()
      await pollSlugCell(RENAMED_SLUG)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        await ensureSlugRestored()
        slugRestored = true
      } catch {
        slugRestored = false
      }
      await closeSettings().catch(() => {})
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    expect(slugRestored).toBe(true)
  })
})
