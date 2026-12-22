import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'CONSIST70TOKEN'
const RESTORE_TOKEN = 'RESTORE70TOKEN'
const REVOKE_HEADING = 'OpenAI の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'OpenAI を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：メモ鳥、Kodama。'
const CHECK_LABELS = [
  '再ログインが必要な認証情報',
  '認証情報のないモデル',
  '停止した削除処理',
  '所有者のいない記憶',
  '未適用の設定',
]
const COVERAGE_LABEL = '認証情報のないモデル'
const FINAL_CHECK_PREFIX = '最終チェック：'
const CLEAN_TEXT = '不整合は見つかりませんでした。'
const SUCCESS_TOAST = 'チェックしました'
const FINDING_CONTENT = 'OpenAI の認証情報がありません'

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Consistency coverage finding via revoke, clean after restore', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = settingsDialog.getByRole('region', { name: '認証情報', exact: true })
    const emptyText = settingsDialog.getByText('まだ接続されていません', { exact: true })
    const providerInput = settingsDialog.locator('input[name="provider"]')
    const secretInput = settingsDialog.getByLabel('キー', { exact: true })
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'OpenAI', exact: true }) })
    const revokeTrigger = openaiRow.getByRole('button', { name: '失効', exact: true }).first()
    const revokeDialog = page.getByRole('alertdialog').filter({ hasText: REVOKE_HEADING })
    const revokeConfirm = revokeDialog.getByRole('button', { name: '失効', exact: true })
    const revokeToast = settingsDialog.getByText('失効させました').first()
    const registerToast = settingsDialog.getByText('認証情報を登録しました').first()
    const checkButton = settingsDialog.getByRole('button', { name: '今すぐチェック', exact: true })
    const badges = settingsDialog.locator('[data-slot="badge"]')
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const checkToast = dialogNotifications.getByText(SUCCESS_TOAST, { exact: true }).first()
    const findingsRegion = settingsDialog.getByRole('region', { name: '検出された不整合' })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    let restored = false
    let cleanVerified = false
    let echoVerified = false

    const expectSingleValidOpenaiRow = async (): Promise<void> => {
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect(openaiRow).toContainText('有効')
      await expect(openaiRow).toContainText('に登録')
    }
    const openSection = async (name: string): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name, exact: true }).click()
    }
    const openCredentialsSection = async (): Promise<void> => {
      await openSection('認証情報')
      await expect(credentialsRegion).toBeVisible()
    }
    const registerSeededKey = async (): Promise<void> => {
      await openCredentialsSection()
      await expect(emptyText).toBeVisible()
      await settingsDialog
        .getByRole('article', { name: 'OpenAI', exact: true })
        .getByRole('button', { name: 'OpenAI の設定', exact: true })
        .click()
      await expect(providerInput).toHaveValue('openai')
      await expect(registerButton).toBeDisabled()
      await secretInput.fill(SEEDED_KEY)
      await expect(registerButton).toBeEnabled()
      await registerButton.click()
      await expect(registerToast).toBeVisible()
      restored = true
      await expect(secretInput).toHaveValue('')
      await settingsDialog
        .getByRole('button', { name: '認証情報の一覧へ戻る', exact: true })
        .click()
      await expect(credentialsRegion).toBeVisible()
      await expectSingleValidOpenaiRow()
      await expect(emptyText).toHaveCount(0)
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }
    const revokeSeededCredential = async (): Promise<void> => {
      await openCredentialsSection()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await revokeTrigger.click()
      await expect(revokeDialog).toBeVisible()
      await expect(revokeDialog.getByRole('heading', { name: REVOKE_HEADING })).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = (await revokeDialog.textContent()) ?? ''
            return text.includes('メモ鳥、Kodama')
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(revokeDialog).toContainText(AFFECTED_TEXT)
      await expect(revokeConfirm).toBeEnabled()
      await revokeConfirm.click()
      await expect(revokeToast).toBeVisible()
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect(emptyText).toBeVisible()
      await expect(revokeDialog).toBeHidden()
    }
    const readBadgeCounts = async (): Promise<(number | null)[]> => {
      const badgeTexts = (await badges.allTextContents().catch(() => [])).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
      const counts: (number | null)[] = []
      for (let index = 0; index < CHECK_LABELS.length; index += 1) {
        const label = CHECK_LABELS[index] ?? ''
        const text = badgeTexts[index] ?? ''
        if (!text.startsWith(label)) {
          counts.push(null)
          continue
        }
        const rest = text.slice(label.length).trim()
        counts.push(rest === '不明' ? null : Number.parseInt(rest, 10))
      }
      return counts
    }
    const coverageCount = async (): Promise<number | null> => {
      const counts = await readBadgeCounts()
      return counts[CHECK_LABELS.indexOf(COVERAGE_LABEL)] ?? null
    }
    const expectBadgeTextsInOrder = async (expected: (number | null)[]): Promise<void> => {
      await expect
        .poll(async () => badges.count(), { timeout: 30_000, intervals: [250] })
        .toBe(CHECK_LABELS.length)
      const badgeTexts = (await badges.allTextContents()).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
      for (let index = 0; index < CHECK_LABELS.length; index += 1) {
        const label = CHECK_LABELS[index] ?? ''
        expect(badgeTexts[index] ?? '').toBe(label + ' ' + String(expected[index]))
      }
      expect(await readBadgeCounts()).toEqual(expected)
    }
    const runCheckAndPollClean = async (): Promise<void> => {
      await openSection('整合性')
      await expect(checkButton).toBeVisible()
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      await expect(settingsDialog.getByText(CLEAN_TEXT, { exact: true })).toBeVisible({
        timeout: 60_000,
      })
      await expect.poll(async () => coverageCount(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await expect(checkToast).toBeVisible({ timeout: 30_000 })
    }
    const sendAndVerifyEcho = async (token: string): Promise<void> => {
      await composer.fill(token)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, token), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, token)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + token + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
    }

    try {
      await revokeSeededCredential()
      await openSection('整合性')
      await expect(checkButton).toBeVisible()
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      await expect.poll(async () => coverageCount(), { timeout: 60_000, intervals: [250] }).toBe(2)
      await expect
        .poll(
          async () => ((await settingsDialog.textContent()) ?? '').includes(FINAL_CHECK_PREFIX),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await expect(checkToast).toBeVisible({ timeout: 30_000 })
      await expectBadgeTextsInOrder([0, 2, 0, 0, 0])

      await expect(findingsRegion).toBeVisible()
      const headerCells = (await findingsRegion.getByRole('columnheader').allTextContents()).map(
        (text) => text.replace(/\s+/g, ' ').trim(),
      )
      expect(headerCells).toEqual(['チェック', 'エージェント', '内容', '対応'])
      const allRows = findingsRegion.getByRole('row')
      await expect.poll(async () => allRows.count(), { timeout: 30_000, intervals: [250] }).toBe(3)
      const findings: string[][] = []
      for (let rowIndex = 1; rowIndex <= 2; rowIndex += 1) {
        const cells = (await allRows.nth(rowIndex).getByRole('cell').allInnerTexts()).map((text) =>
          text.replace(/\s+/g, ' ').trim(),
        )
        expect(cells).toHaveLength(4)
        expect(cells[0]).toBe(COVERAGE_LABEL)
        expect(cells[2]).toBe(FINDING_CONTENT)
        expect(cells[3]).toBe('要対応')
        findings.push(cells)
      }
      expect(new Set(findings.map((cells) => cells[1]))).toEqual(new Set(['Kodama', 'メモ鳥']))
      await registerSeededKey()
      await runCheckAndPollClean()
      await expectBadgeTextsInOrder([0, 0, 0, 0, 0])
      await expect(settingsDialog.getByText(CLEAN_TEXT, { exact: true })).toBeVisible()
      await expect(findingsRegion).toHaveCount(0)
      cleanVerified = true
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await sendAndVerifyEcho(TOKEN)
      echoVerified = true
      await expect(composer).toBeEnabled()
    } finally {
      try {
        if (await revokeDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
        }
        if (!restored) {
          await openCredentialsSection()
          await expect
            .poll(async () => (await openaiRow.count()) > 0 || (await emptyText.count()) > 0, {
              timeout: 30_000,
              intervals: [250],
            })
            .toBe(true)
          if ((await openaiRow.count()) === 0) {
            await registerSeededKey()
          } else {
            await expectSingleValidOpenaiRow()
            restored = true
          }
        }
      } catch {}
      try {
        if (restored && !cleanVerified) {
          await runCheckAndPollClean()
          await expectBadgeTextsInOrder([0, 0, 0, 0, 0])
          await expect(findingsRegion).toHaveCount(0)
          cleanVerified = true
        }
      } catch {}
      try {
        if (!echoVerified && restored) {
          if (await settingsDialog.isVisible().catch(() => false)) {
            await page.keyboard.press('Escape').catch(() => {})
            await expect(settingsDialog)
              .toBeHidden()
              .catch(() => {})
          }
          await sendAndVerifyEcho(RESTORE_TOKEN)
          echoVerified = true
        }
      } catch {}
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
