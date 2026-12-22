import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const CONFIRM_TEXT = '未保存の設定があります。保存せずに移動しますか？'

type ConflictRound = { aModel: string; bModel: string }

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
  let context: BrowserContext
  let pageA: Page
  let pageB: Page
  const pageErrorsA: string[] = []
  const pageErrorsB: string[] = []
  const dialogMessages: string[] = []
  let originalModel: string

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    context = await browser.newContext()
    pageA = await context.newPage()
    pageB = await context.newPage()
    for (const page of [pageA, pageB]) {
      page.on('dialog', async (dialog) => {
        dialogMessages.push(dialog.message())
        await dialog.accept().catch(() => {})
      })
    }
    pageA.on('pageerror', (error) => {
      pageErrorsA.push(String(error))
    })
    pageB.on('pageerror', (error) => {
      pageErrorsB.push(String(error))
    })
    await pageA.setViewportSize({ width: 1280, height: 800 })
    await pageB.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(pageA, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(pageA)
    await waitIdle(pageA)
    await pageB.goto('/')
    await waitTranscriptLoaded(pageB)
    await waitIdle(pageB)
    await fakeControl({ delayMs: 0 })
    await expect(modelButtonOf(pageA)).toBeEnabled()
    originalModel = await modelTextOf(pageA)
  })

  test.afterAll(async () => {
    await pageA.close().catch(() => {})
    await pageB.close().catch(() => {})
    await context.close().catch(() => {})
  })

  const panelOf = (page: Page) => page.getByRole('complementary', { name: 'エージェントの詳細' })
  const detailsTabOf = (page: Page) =>
    panelOf(page).getByRole('tablist', { name: '表示する内容' }).getByRole('tab', { name: '詳細' })
  const modelButtonOf = (page: Page) => panelOf(page).getByRole('button', { name: /^モデル / })
  const conflictCalloutOf = (page: Page) =>
    panelOf(page).getByText('設定が別の場所で更新されました')
  const conflictStatusOf = (page: Page) =>
    panelOf(page).locator('[role="status"]').filter({ hasText: '設定が別の場所で更新されました' })

  const closeToasts = async (page: Page): Promise<void> => {
    const closers = page.getByRole('button', { name: '通知を閉じる' })
    for (let i = 0; i < 10; i++) {
      if ((await closers.count().catch(() => 0)) === 0) break
      await closers
        .first()
        .click()
        .catch(() => {})
    }
  }
  const modelTextOf = async (page: Page): Promise<string> =>
    (await modelButtonOf(page).innerText()).trim()
  const selectModel = async (page: Page, model: string): Promise<void> => {
    await closeToasts(page)
    await expect(modelButtonOf(page)).toBeEnabled({ timeout: 30_000 })
    await modelButtonOf(page).click()
    await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
    await page.getByRole('option', { name: model, exact: true }).click()
    await expect
      .poll(async () => modelTextOf(page), { timeout: 30_000, intervals: [250] })
      .toContain(model)
  }
  const expectAppliedParity = async (page: Page): Promise<void> => {
    await closeToasts(page)
    await page.getByRole('button', { name: '設定' }).first().click()
    const kodamaRow = page
      .getByRole('region', { name: 'エージェント一覧' })
      .getByRole('row')
      .filter({ hasText: 'assistant' })
    await expect(kodamaRow.getByText('適用済み', { exact: true })).toBeVisible()
    await kodamaRow.getByRole('link', { name: 'Kodama', exact: true }).click()
    await expect(page.getByText(/適用済み (\d+) \/ 最新 \1$/u)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('navigation', { name: '設定の項目' })).toBeHidden()
  }
  const produceConflict = async (): Promise<ConflictRound> => {
    await pageB.goto('/')
    await waitTranscriptLoaded(pageB)
    await waitIdle(pageB)
    await detailsTabOf(pageB).click()
    await expect(modelButtonOf(pageB)).toBeEnabled()
    await expect(modelButtonOf(pageB)).toHaveText(originalModel)
    await expect(modelButtonOf(pageA)).toHaveText(originalModel)

    await modelButtonOf(pageA).click()
    await expect(pageA.getByRole('combobox', { name: 'モデルを検索' })).toHaveValue('')
    const alternatives = pageA
      .getByRole('option', { disabled: false })
      .filter({ hasNotText: '（選択中）' })
    await expect(alternatives.nth(1)).toBeVisible()
    const aModel = (await alternatives.nth(0).innerText()).trim()
    const bModel = (await alternatives.nth(1).innerText()).trim()
    await pageA.keyboard.press('Escape')

    const release = Promise.withResolvers<void>()
    let waiting = false
    await pageB.route(
      (url) => url.pathname.endsWith('/saveSettings'),
      async (route) => {
        waiting = true
        await release.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await selectModel(pageB, bModel)
      await expect.poll(() => waiting).toBe(true)
      await selectModel(pageA, aModel)
      await expectAppliedParity(pageA)
    } finally {
      release.resolve()
    }
    await expect(conflictCalloutOf(pageB)).toBeVisible({ timeout: 30_000 })
    return { aModel, bModel }
  }
  const assertDialogTextsIfAny = (): void => {
    for (const message of dialogMessages) {
      expect(message).toBe(CONFIRM_TEXT)
    }
  }
  const restoreModel = async (): Promise<void> => {
    await pageA.goto('/')
    await waitTranscriptLoaded(pageA)
    await waitIdle(pageA)
    await detailsTabOf(pageA).click()
    await expect(modelButtonOf(pageA)).toBeEnabled()
    if ((await modelTextOf(pageA)) !== originalModel) await selectModel(pageA, originalModel)
    await expectAppliedParity(pageA)
  }

  test('resolves an autosave conflict by loading the latest settings', async () => {
    try {
      const producedRound = await produceConflict()
      await expect(conflictStatusOf(pageB)).toContainText('設定が別の場所で更新されました')
      await expect(
        panelOf(pageB).getByText('自動保存を止めています。編集中の内容は残っています。'),
      ).toBeVisible()
      await expect(panelOf(pageB).getByRole('button', { name: '最新の設定に戻す' })).toBeVisible()
      await expect(panelOf(pageB).getByRole('button', { name: '自分の編集で上書き' })).toBeVisible()
      await expect
        .poll(async () => modelTextOf(pageB), { timeout: 30_000, intervals: [250] })
        .toContain(producedRound.bModel)
      await expect(conflictCalloutOf(pageA)).toHaveCount(0)

      await panelOf(pageB).getByRole('button', { name: '最新の設定に戻す' }).click()
      await expect(conflictCalloutOf(pageB)).toHaveCount(0)
      await expect
        .poll(async () => modelTextOf(pageB), { timeout: 30_000, intervals: [250] })
        .toContain(producedRound.aModel)
      await expectAppliedParity(pageB)

      assertDialogTextsIfAny()
      expect(pageErrorsA).toEqual([])
      expect(pageErrorsB).toEqual([])
    } finally {
      await restoreModel()
    }
  })

  test('resolves an autosave conflict by saving the local edit', async () => {
    try {
      const producedRound = await produceConflict()
      await expect(conflictStatusOf(pageB)).toContainText('設定が別の場所で更新されました')
      await expect(panelOf(pageB).getByRole('button', { name: '最新の設定に戻す' })).toBeVisible()
      await expect(panelOf(pageB).getByRole('button', { name: '自分の編集で上書き' })).toBeVisible()
      await expect
        .poll(async () => modelTextOf(pageB), { timeout: 30_000, intervals: [250] })
        .toContain(producedRound.bModel)

      await panelOf(pageB).getByRole('button', { name: '自分の編集で上書き' }).click()
      await expect(conflictCalloutOf(pageB)).toHaveCount(0)
      await expectAppliedParity(pageB)
      await pageB.goto('/')
      await waitTranscriptLoaded(pageB)
      await waitIdle(pageB)
      await expect
        .poll(async () => modelTextOf(pageB), { timeout: 30_000, intervals: [250] })
        .toContain(producedRound.bModel)

      assertDialogTextsIfAny()
      expect(pageErrorsA).toEqual([])
      expect(pageErrorsB).toEqual([])
    } finally {
      await restoreModel()
    }
  })
})
