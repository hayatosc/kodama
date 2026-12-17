import { expect, test, type Page, type Route } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const BOGUS_MODEL_ID = 'gpt-bogus-30'

const isSaveSettings = (url: URL): boolean => url.pathname.endsWith('/saveSettings')

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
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
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  const panel = () => page.getByRole('complementary', { name: 'エージェントの詳細' })
  const detailsTab = () =>
    panel().getByRole('tablist', { name: '表示する内容' }).getByRole('tab', { name: '詳細' })
  const toolsTab = () =>
    panel().getByRole('tablist', { name: '表示する内容' }).getByRole('tab', { name: 'できること' })
  const modelButton = () => panel().getByRole('button', { name: /^モデル / })
  const providerButton = () => panel().getByRole('button', { name: /^プロバイダー / })
  const jsonBox = () => page.getByRole('textbox', { name: '設定（JSON）' })
  const versionHeading = () => page.getByRole('heading', { name: /設定（バージョン \d+）/ })
  const kodamaSettingsCell = () =>
    page
      .getByRole('region', { name: 'エージェント一覧' })
      .getByRole('row')
      .filter({ hasText: 'assistant' })
      .getByRole('cell')
      .nth(2)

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
  const modelText = async (): Promise<string> =>
    (await modelButton()
      .textContent()
      .catch(() => '')) ?? ''
  const selectModel = async (model: string): Promise<void> => {
    await closeToasts()
    await expect(modelButton()).toBeEnabled({ timeout: 30_000 })
    await modelButton().click()
    await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
    await page.getByRole('option', { name: model, exact: true }).click()
    await expect
      .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
      .toContain(model)
  }
  const openSettingsAgents = async (): Promise<void> => {
    await closeToasts()
    await page.getByRole('button', { name: '設定' }).first().click()
    await expect(page.getByRole('region', { name: 'エージェント一覧' })).toBeVisible()
  }
  const closeSettings = async (): Promise<void> => {
    await page.keyboard.press('Escape')
  }
  const readSettingsVersion = async (): Promise<number> => {
    await openSettingsAgents()
    const cell = kodamaSettingsCell()
    await expect
      .poll(
        async () => {
          const text = ((await cell.textContent().catch(() => '')) ?? '').trim()
          const match = /^(\d+) \/ (\d+)$/.exec(text)
          return match !== null && match[1] === match[2] ? text : ''
        },
        { timeout: 30_000, intervals: [250] },
      )
      .not.toBe('')
    const text = ((await cell.textContent().catch(() => '')) ?? '').trim()
    await closeSettings()
    const match = /^(\d+) \//.exec(text)
    expect(match).not.toBeNull()
    return Number(match?.[1] ?? '0')
  }
  const expectSettingsVersion = async (version: number): Promise<void> => {
    await openSettingsAgents()
    const cell = kodamaSettingsCell()
    const expected = version + ' / ' + version
    await expect
      .poll(async () => ((await cell.textContent().catch(() => '')) ?? '').trim(), {
        timeout: 30_000,
        intervals: [250],
      })
      .toBe(expected)
    await closeSettings()
  }
  const headingVersion = async (): Promise<number> => {
    const text =
      (await versionHeading()
        .textContent()
        .catch(() => '')) ?? ''
    const match = /バージョン (\d+)/.exec(text)
    return Number(match?.[1] ?? '0')
  }
  const saveJsonModel = async (
    modelId: string,
    memo: string,
    beforeVersion: number,
  ): Promise<boolean> => {
    const original = await jsonBox().inputValue()
    const edited = original.replace(/"modelId"\s*:\s*"[^"]*"/, '"modelId": "' + modelId + '"')
    expect(edited).not.toBe(original)
    await jsonBox().fill(edited)
    await page.getByRole('textbox', { name: 'メモ' }).fill(memo)
    const saveButton = page.getByRole('button', { name: '新しいバージョンとして保存' })
    await expect(saveButton).toBeEnabled({ timeout: 30_000 })
    await saveButton.click()
    return expect(
      page.getByRole('heading', { name: '設定（バージョン ' + String(beforeVersion + 1) + '）' }),
    )
      .toBeVisible({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false)
  }
  const openAgentDetail = async (): Promise<void> => {
    await openSettingsAgents()
    await page
      .getByRole('region', { name: 'エージェント一覧' })
      .getByRole('link', { name: 'Kodama' })
      .click()
    await expect(versionHeading()).toBeVisible({ timeout: 30_000 })
    await expect(jsonBox()).toBeVisible()
  }

  test('Autosave failure and unusable-model callouts', async () => {
    let saveAttempts = 0
    const handler = async (route: Route): Promise<void> => {
      saveAttempts++
      await route.abort().catch(() => {})
    }
    try {
      await expect(panel()).toBeVisible()
      await detailsTab().click()
      await expect(detailsTab()).toHaveAttribute('aria-selected', 'true')
      await expect(providerButton()).toHaveText(/openai/)
      await expect
        .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
        .toContain('GPT-6 Luna')
      const beforeVersion = await readSettingsVersion()
      await page.route(isSaveSettings, handler)
      await selectModel('GPT-4')
      await expect(panel().getByText('設定を自動保存できませんでした')).toBeVisible({
        timeout: 30_000,
      })
      await expect(panel().getByRole('button', { name: 'もう一度保存' })).toBeVisible()
      expect(saveAttempts).toBeGreaterThanOrEqual(2)
      await page.unroute(isSaveSettings, handler).catch(() => {})
      await closeToasts()
      await panel().getByRole('button', { name: 'もう一度保存' }).click()
      await expect(panel().getByText('設定を自動保存できませんでした')).toHaveCount(0)
      await expectSettingsVersion(beforeVersion + 1)
      await expect
        .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
        .toContain('GPT-4')

      await selectModel('GPT-6 Luna')

      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await page.unroute(isSaveSettings, handler).catch(() => {})
      await closeToasts().catch(() => {})
      const retryButton = panel().getByRole('button', { name: 'もう一度保存' })
      if (await retryButton.isVisible().catch(() => false)) {
        await retryButton.click().catch(() => {})
        await expect(panel().getByText('設定を自動保存できませんでした'))
          .toHaveCount(0)
          .catch(() => {})
      }
      if (!(await modelText()).includes('GPT-6 Luna')) {
        await selectModel('GPT-6 Luna').catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test('Autosave failure and unusable-model callouts — unusable-model callout (Part B)', async () => {
    let bogusApplied = false
    try {
      await expect(panel()).toBeVisible()
      await detailsTab().click()
      await expect
        .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
        .toContain('GPT-6 Luna')

      await openAgentDetail()
      const beforeVersion = await headingVersion()
      bogusApplied = await saveJsonModel(BOGUS_MODEL_ID, 'e2e-30-bogus', beforeVersion)
      if (!bogusApplied) {
        const rejectionToast = page
          .getByRole('dialog')
          .getByRole('region', { name: '通知' })
          .getByText('設定を保存できませんでした')
        const rejectionSeen = await expect(rejectionToast)
          .toBeVisible({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false)
        test.fixme(
          true,
          'Bogus modelId never reaches the profile panel via settings JSON: save rejected (rejection toast seen: ' +
            String(rejectionSeen) +
            '; generator session observed "Unknown model: openai/' +
            BOGUS_MODEL_ID +
            '" and the version stayed ' +
            String(beforeVersion) +
            '). Unblocking requires a catalog-retired saved-model fixture; the unreachable-model assertions are retained below for when it applies.',
        )
        throw new Error('unreachable: fixme abort above')
      }
      await closeSettings()
      await expect(panel().getByText('このモデルは現在選べません')).toBeVisible({ timeout: 30_000 })
      await expect(panel().getByText('別のモデルを選ぶまで、機能は変更できません。')).toBeVisible()
      await expect(providerButton()).toBeEnabled({ timeout: 30_000 })
      await expect(modelButton()).toBeEnabled({ timeout: 30_000 })
      await modelButton().click()
      await expect(page.getByRole('combobox', { name: 'モデルを検索' })).toBeVisible()
      await page.keyboard.press('Escape')
      await toolsTab().click()
      await expect(toolsTab()).toHaveAttribute('aria-selected', 'true')
      const toolsPanel = panel().getByRole('tabpanel', { name: 'できること' })
      await expect(
        toolsPanel.getByRole('radio', { name: '重要な操作のみ確認する', exact: true }),
      ).toBeDisabled()
      await expect(
        toolsPanel.getByRole('switch', { name: 'コードの実行', exact: true }),
      ).toBeDisabled()

      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      if (bogusApplied) {
        await openAgentDetail().catch(() => {})
        const currentVersion = await headingVersion().catch(() => 0)
        await saveJsonModel('gpt-6-luna', 'e2e-30-restore', currentVersion).catch(() => {})
        await closeSettings().catch(() => {})
        await expect(panel().getByText('このモデルは現在選べません'))
          .toHaveCount(0)
          .catch(() => {})
        if (!(await modelText()).includes('GPT-6 Luna')) {
          await selectModel('GPT-6 Luna').catch(() => {})
        }
      }
      await page.keyboard.press('Escape').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
