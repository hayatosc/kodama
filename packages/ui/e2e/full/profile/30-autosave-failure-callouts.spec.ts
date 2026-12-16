/**
 * Autosave failure and unusable-model callouts (§7), in two separate parts so a
 * fixme Part B cannot skip Part A.
 *
 * Part A (failure callout): the profile autosave remote is the SvelteKit remote
 * function whose pathname ends /saveSettings (discovered in the browser network
 * log; same endpoint as scenarios 21/29). Generator discovery: the settings
 * editor auto-retries a failed save once and only latches the retry-needed
 * callout on the second failure (retries > 1) — exactly two rejected saves and
 * two 設定を保存できませんでした toasts were observed before
 * 設定を自動保存できませんでした + もう一度保存 appeared, and aborting only
 * the first save lets the auto-retry succeed (scenario 21). Part A therefore
 * aborts every saveSettings while armed (each abort/continue wrapped in
 * .catch(() => {}), per the batch-5 "Route is already handled" lesson), then
 * unroutes, clicks もう一度保存 and polls the settings version increment.
 *
 * Part B (unusable model): editing 設定（JSON） model.modelId to a bogus id in
 * settings and saving as a new version was verified in-session to be REJECTED
 * by the server ("Unknown model: openai/gpt-bogus-30" toast; version stayed
 * 2), so the bogus model never reaches the profile panel through this
 * technique. Part B therefore polls the applied version after the JSON save
 * and, when it does not increment, marks itself test.fixme() with that reason
 * (per the plan) instead of fake-passing; the profile assertions below run
 * only if a future build applies the bogus version. Restore is via a corrected
 * JSON save in finally.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const BOGUS_MODEL_ID = 'gpt-bogus-30'

// Profile config autosave remote function discovered from the browser network log (see header).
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
    panel().getByRole('tablist', { name: '表示する内容' }).getByRole('tab', { name: 'ツール' })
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

  // Toasts overlay the profile panel; dismiss them before panel clicks.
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
  // Picker buttons are transiently disabled right after load/settings close (D10): poll enabled first.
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
  // Edit modelId in the 設定（JSON） textbox on the open agent detail and save as a new
  // version; returns whether the heading version incremented (applied) within the poll.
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
    // Abort every saveSettings while armed; abort/continue guarded so a second
    // invocation can never throw "Route is already handled" into the test.
    const handler = async (route: Route): Promise<void> => {
      saveAttempts++
      await route.abort().catch(() => {})
    }
    try {
      // 1. Fresh seeded stack. Part A: abort the profile config-save remote request once (discover endpoint from network log), then change model in 詳細 tab. Callout 設定を自動保存できませんでした with もう一度保存 (§7). Restore routing, click もう一度保存, poll applied value, restore GPT-6 Luna. (Endpoint suffix /saveSettings confirmed in-session; the editor auto-retries once, so every save is aborted while armed — see header.)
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
      // Picker shows the draft immediately; the failure latches only on the second rejected save.
      await expect(panel().getByText('設定を自動保存できませんでした')).toBeVisible({
        timeout: 30_000,
      })
      await expect(panel().getByRole('button', { name: 'もう一度保存' })).toBeVisible()
      expect(saveAttempts).toBeGreaterThanOrEqual(2)
      await page.unroute(isSaveSettings, handler).catch(() => {})
      await closeToasts()
      await panel().getByRole('button', { name: 'もう一度保存' }).click()
      await expect(panel().getByText('設定を自動保存できませんでした')).toHaveCount(0)
      // Applied proof: the settings version increments by exactly one and reaches parity.
      await expectSettingsVersion(beforeVersion + 1)
      await expect
        .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
        .toContain('GPT-4')

      // 2. Restore GPT-6 Luna (also in finally). Poll applied value after restore.
      await selectModel('GPT-6 Luna')

      // 3. Check failure conditions: save failure is silent, もう一度保存 missing — covered by the callout/button/attempt assertions above; applied value is polled by settings version, never a fixed sleep.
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
      // ALWAYS restore the seeded model, even when an assertion failed mid-change.
      if (!(await modelText()).includes('GPT-6 Luna')) {
        await selectModel('GPT-6 Luna').catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test('Autosave failure and unusable-model callouts — unusable-model callout (Part B)', async () => {
    let bogusApplied = false
    try {
      // 1. Part B baseline: fresh seeded model GPT-6 Luna applied (Part A finally restores it); poll the picker before editing JSON.
      await expect(panel()).toBeVisible()
      await detailsTab().click()
      await expect
        .poll(async () => modelText(), { timeout: 30_000, intervals: [250] })
        .toContain('GPT-6 Luna')

      // 2. In settings agent detail, edit 設定（JSON） model.modelId to a bogus id, save as new version, then open the profile 詳細 tab. Restore afterwards via a corrected JSON save (finally). Poll for applied version in settings before judging the profile; if the bogus model never reaches the profile panel, mark Part B exploratory rather than failed-pass.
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
      // Applied in settings — now judge the profile panel.
      await closeSettings()
      await expect(panel().getByText('このモデルは現在選べません')).toBeVisible({ timeout: 30_000 })
      await expect(
        panel().getByText('別のモデルを選ぶまで、ツールは変更できません。'),
      ).toBeVisible()
      // Provider/model pickers still work while the model is unusable.
      await expect(providerButton()).toBeEnabled({ timeout: 30_000 })
      await expect(modelButton()).toBeEnabled({ timeout: 30_000 })
      await modelButton().click()
      await expect(page.getByRole('combobox', { name: 'モデルを検索' })).toBeVisible()
      await page.keyboard.press('Escape')
      // Tool policy edits are blocked under the unusable-model callout.
      await toolsTab().click()
      await expect(toolsTab()).toHaveAttribute('aria-selected', 'true')
      const toolsPanel = panel().getByRole('tabpanel', { name: 'ツール' })
      await expect(
        toolsPanel.getByRole('combobox', { name: 'current_time の方針', exact: true }),
      ).toBeDisabled()
      await expect(
        toolsPanel.getByRole('switch', { name: 'current_time', exact: true }),
      ).toBeDisabled()

      // 3. Check failure conditions: tool edits remain enabled under the unusable-model callout — covered by the disabled switch/select assertions above (only reachable when the bogus version applies; today Part B is fixme per step 2).
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      if (bogusApplied) {
        // Restore via a corrected JSON save (settings agent detail), then poll the profile.
        await openAgentDetail().catch(() => {})
        const currentVersion = await headingVersion().catch(() => 0)
        await saveJsonModel('gpt-6-luna', 'e2e-30-restore', currentVersion).catch(() => {})
        await closeSettings().catch(() => {})
        await expect(panel().getByText('このモデルは現在選べません'))
          .toHaveCount(0)
          .catch(() => {})
        // Picker fallback: pickers stay enabled under the callout, so this also restores if JSON did not.
        if (!(await modelText()).includes('GPT-6 Luna')) {
          await selectModel('GPT-6 Luna').catch(() => {})
        }
      }
      await page.keyboard.press('Escape').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
