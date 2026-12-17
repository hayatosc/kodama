import { expect, test, type Page, type Route } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_A = 'GATE21A'
const TOKEN_B = 'GATE21B'
const TOKEN_C = 'GATE21C'
const OTHER_TEXT = 'GATE21OTHER'

const isSendInput = (url: URL): boolean => url.pathname.endsWith('/sendInput')
const isSaveSettings = (url: URL): boolean => url.pathname.endsWith('/saveSettings')

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Failed/unsent lists while unavailable and settings-gate blocked send', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sheetGroup = page.locator('[aria-label="送信前のメッセージ"]')
    const settingsButton = page.getByRole('button', { name: '設定' }).first()
    const modelButton = page.getByRole('button', { name: /^モデル / })
    const failedItem = (token: string) =>
      sheetGroup
        .getByRole('region', { name: '送信に失敗したメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: token })
    const unsentItem = (token: string) =>
      sheetGroup
        .getByRole('region', { name: '未送信のメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: token })
    const abortNextSendInput = async (): Promise<() => Promise<void>> => {
      let aborted = false
      const handler = async (route: Route): Promise<void> => {
        if (!aborted) {
          aborted = true
          await route.abort()
          return
        }
        await route.continue()
      }
      await page.route(isSendInput, handler)
      return async () => {
        await page.unroute(isSendInput, handler).catch(() => {})
      }
    }
    const closeToasts = async (): Promise<void> => {
      const closers = page.getByRole('button', { name: '通知を閉じる' })
      for (let i = 0; i < 10; i++) {
        if ((await closers.count().catch(() => 0)) === 0) break
        await closers
          .first()
          .click()
          .catch(() => {})
      }
    }
    const selectModel = async (model: string): Promise<void> => {
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      await page
        .getByRole('option', {
          name: new RegExp('^' + model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(（選択中）)?$'),
        })
        .click()
      await expect(page.getByRole('button', { name: 'モデル ' + model })).toBeVisible({
        timeout: 30_000,
      })
    }
    const resolveSaveFailure = async (): Promise<void> => {
      const retry = page.getByRole('button', { name: 'もう一度保存' }).first()
      if (await retry.isVisible().catch(() => false)) {
        await retry.click().catch(() => {})
      }
    }
    const expectAppliedParity = async (): Promise<void> => {
      await settingsButton.click()
      const settingsCell = page
        .getByRole('region', { name: 'エージェント一覧' })
        .getByRole('row')
        .filter({ hasText: 'assistant' })
        .getByRole('cell')
        .nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await settingsCell.textContent().catch(() => '')) ?? '').trim()
            const match = /^(\d+) \/ (\d+)$/.exec(text)
            return match !== null && match[1] === match[2]
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await page.keyboard.press('Escape')
    }
    const armDelayedSaveFailure = async (): Promise<{
      wasSeen: () => boolean
      unroute: () => Promise<void>
    }> => {
      let seen = false
      let aborted = false
      const handler = async (route: Route): Promise<void> => {
        if (!aborted) {
          aborted = true
          seen = true
          await new Promise<void>((resolve) => {
            setTimeout(() => resolve(), 6000)
          })
          await route.abort().catch(() => {})
          return
        }
        await route.continue()
      }
      await page.route(isSaveSettings, handler)
      return {
        wasSeen: () => seen,
        unroute: async () => {
          await page.unroute(isSaveSettings, handler).catch(() => {})
        },
      }
    }
    const runGateCycle = async (
      targetModel: string,
      gateToken: string,
      otherTextWhileWaiting: string | null,
    ): Promise<void> => {
      await closeToasts()
      const arm = await armDelayedSaveFailure()
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(targetModel)
      await page.getByRole('option', { name: targetModel, exact: true }).click()
      await expect.poll(() => arm.wasSeen(), { timeout: 30_000, intervals: [250] }).toBe(true)
      await composer.fill(gateToken)
      await composer.press('Enter')
      if (otherTextWhileWaiting !== null) {
        await composer.fill(otherTextWhileWaiting)
      }
      const gateToast = page
        .locator('[data-slot="toast"]')
        .filter({ hasText: '送信を中止しました' })
      await expect(gateToast).toBeVisible({ timeout: 30_000 })
      await expect(gateToast).toContainText('設定を保存できませんでした')
      await arm.unroute()
    }
    const resumeAgent = async (): Promise<void> => {
      await closeToasts()
      await settingsButton.click()
      await page.getByRole('button', { name: '再開', exact: true }).first().click()
      await expect(page.getByText('Kodama を再開しました')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(composer).toBeEnabled()
    }
    try {
      const callsBefore = (await fakeState()).calls.length

      const unrouteAbort = await abortNextSendInput()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      const failedA = failedItem(TOKEN_A)
      await expect(failedA).toBeVisible({ timeout: 30_000 })
      await expect(failedA.getByRole('button', { name: '再送' })).toBeEnabled()
      await expect(failedA.getByRole('button', { name: '破棄' })).toBeEnabled()
      expect(await userPillCount(page, TOKEN_A)).toBe(0)
      await unrouteAbort()

      await settingsButton.click()
      await page.getByRole('button', { name: '一時停止', exact: true }).first().click()
      const confirmDialog = page.getByRole('alertdialog')
      await expect(confirmDialog).toContainText('Kodama を一時停止しますか？')
      await confirmDialog.getByRole('button', { name: '一時停止', exact: true }).click()
      await expect(page.getByText('Kodama を一時停止しました')).toBeVisible()
      await page.keyboard.press('Escape')

      await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
      await expect(page.getByLabel('一時停止中のため送信できません')).toBeDisabled()
      await expect(failedA.getByRole('button', { name: '再送' })).toBeDisabled()
      await expect(failedA.getByRole('button', { name: '破棄' })).toBeEnabled()

      await failedA.getByRole('button', { name: '破棄' }).click()
      await expect(failedA).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_A)).toBe(0)
      await resumeAgent()

      await runGateCycle('GPT-5.1', TOKEN_B, OTHER_TEXT)
      const unsentB = unsentItem(TOKEN_B)
      await expect(unsentB).toBeVisible({ timeout: 30_000 })
      await expect(unsentB.getByRole('button', { name: '送る' })).toBeEnabled()
      await expect(unsentB.getByRole('button', { name: '入力欄に戻す' })).toBeDisabled()
      await expect(unsentB.getByRole('button', { name: '破棄' })).toBeEnabled()
      await expect(composer).toHaveValue(OTHER_TEXT)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      await composer.fill('')
      await expect(unsentB.getByRole('button', { name: '入力欄に戻す' })).toBeEnabled()
      await unsentB.getByRole('button', { name: '破棄' }).click()
      await expect(unsentB).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      await runGateCycle('GPT-4', TOKEN_C, null)
      await expect(composer).toHaveValue(TOKEN_C)
      await expect(unsentItem(TOKEN_C)).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_C)).toBe(0)
      await composer.fill('')

      await closeToasts()
      await selectModel('GPT-6 Luna')
      await resolveSaveFailure()
      await composer.fill('RESTORE21TOKEN')
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, 'RESTORE21TOKEN'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expectAppliedParity()
      const allCalls = (await fakeState()).calls.slice(callsBefore)
      for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) {
        expect(await userPillCount(page, token)).toBe(0)
        expect(
          allCalls.some(
            (c) => c.lastUserText === token || c.userTexts.some((t) => t.includes(token)),
          ),
        ).toBe(false)
      }
    } finally {
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await closeToasts().catch(() => {})
      const paused = await page
        .getByText('一時停止中のため送信できません')
        .isVisible()
        .catch(() => false)
      if (paused) {
        await resumeAgent().catch(() => {})
      }
      for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) {
        const failedDiscard = failedItem(token).getByRole('button', { name: '破棄' })
        if (await failedDiscard.isVisible().catch(() => false)) {
          await failedDiscard.click().catch(() => {})
        }
        const unsentDiscard = unsentItem(token).getByRole('button', { name: '破棄' })
        if (await unsentDiscard.isVisible().catch(() => false)) {
          await unsentDiscard.click().catch(() => {})
        }
      }
      await composer.fill('').catch(() => {})
      const modelLabel = await modelButton
        .first()
        .textContent()
        .catch(() => null)
      if (modelLabel !== null && !modelLabel.includes('GPT-6 Luna')) {
        await closeToasts().catch(() => {})
        await selectModel('GPT-6 Luna').catch(() => {})
        await resolveSaveFailure().catch(() => {})
        await expectAppliedParity().catch(() => {})
      }
      await waitIdle(page).catch(() => {})
    }
  })
})
