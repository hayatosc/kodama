/**
 * SHARED DISPLAY REGRESSION GUARD: fresh agent sees 共有から via default
 * global space, foreign own-scope stays excluded, own-scope listing
 * unchanged (Scenario 119).
 *
 * Ordered-pair contract with 118: this spec runs AFTER 118 in the SAME
 * dedicated shared stack within one playwright.config.ts (KODAMA_E2E_SUITE=shared-origin)
 * run (118-*.spec.ts sorts before 119-*.spec.ts; one stack per run, state
 * shared within the run). The SHARED118TOKEN shared:global row created by
 * 118 persists (118 deletes only its probe118, never the shared record),
 * and 119's beforeAll must NOT wipe state: ensureWorkspace on the shared
 * stack reuses the seeded workspace, so 118's records and probe-deletion
 * state carry over by design. The primary path therefore NEVER dispatches
 * scheduled() (a same-day second dispatch would dedupe to 118's settled
 * consolidate job and silently assert nothing).
 *
 * Standalone fallback (bounded, implemented in step 1): only if the
 * SHARED118TOKEN precondition row is absent on a standalone run, this
 * spec seeds a fresh SHARED119TOKEN pair (Kodama record plus a new
 * probe119 record), dispatches exactly once with scheduled_time = next
 * UTC midnight + 1ms (same-day jobId dedupe bypass; the cursor window
 * also moves past the new seeds), and substitutes SHARED119TOKEN for the
 * rest of the flow. Which path ran is recorded in annotations. The
 * fallback was verified by code-reading against the plan only (see the
 * in-session note); it is bounded to this one precondition + one
 * dispatch and every subsequent assertion is re-run with the substituted
 * token.
 *
 * Seam (supervisor-side, already landed; this spec only consumes it):
 * AgentService.memories() lists readable scopes (own agent scope plus the
 * configured shared spaces, default ['global']) interleaved newest-first
 * under one combined cursor; foreign agent scopes stay excluded. A fresh
 * agent therefore sees the 共有から row through the default global space
 * without any configuration action, while another agent's own-scope
 * record (REG119TOKEN) stays invisible to Kodama.
 *
 * In-session verification note: locators were verified via
 * generator_setup_page on the full-suite stack WITHOUT
 * dispatching scheduled() there - a dispatch from this session would hit
 * the wrong stack, not the shared-origin stack, so neither the
 * 118 producer legs nor this spec's fallback dispatch could be spiked
 * in-session. Verified in session: Kodama composer, ツール tab remember
 * switch, 記憶 tab searchbox (記憶を検索), sidebar main button
 * data-agent-id present. This spec runs only under playwright.config.ts
 * with KODAMA_E2E_SUITE=shared-origin (supervisor-run, after 118); it is
 * therefore NOT fixme, and no assertion is weakened for the in-session
 * gap.
 *
 * Token discipline: every memory assertion is scoped to SHARED118TOKEN
 * (primary) / SHARED119TOKEN (fallback) and REG119TOKEN rows; never
 * global memory counts. Never networkidle; pill polls before waitIdle
 * guard false idle. Never delete Kodama.
 *
 * @module
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  dispatchScheduled,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../boot.ts'

const TOKEN118 = 'SHARED118TOKEN'
const TOKEN119 = 'SHARED119TOKEN'
const SHARED118_CONTENT = 'SHARED118TOKEN shared fact'
const REG_TOKEN = 'REG119TOKEN'
const REG_CONTENT = 'REG119TOKEN probe own fact'
const SLUG = 'probeshared119'
const DISPLAY_NAME = 'ProbeShared119'
const CREATE_MESSAGE = '[e2e:create] ProbeShared119 | probeshared119'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const NO_MATCH_TEXT = '表示中の記憶に一致するものがありません'
const BANNER_TEXT = '最新の 50 件を表示しています。検索もこの範囲が対象です。'
const CONSOLIDATE_PREFIX = 'Job: consolidate scope agent:'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test.describe
  .serial('7. Profile panel - shared origin display (memories() readable scopes)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    // Must NOT wipe state: on the shared stack ensureWorkspace reuses the
    // seeded workspace, so 118's records/probe-deletion state carry over.
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('119 SHARED DISPLAY REGRESSION GUARD: fresh agent sees 共有から via default global space, foreign own-scope stays excluded, own-scope listing unchanged', async () => {
    test.setTimeout(900_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'メイン' })
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    const kodamaMainButton = page
      .locator('button[data-agent-id]')
      .filter({ hasText: 'メイン' })
      .first()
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
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let activeToken = TOKEN118
    let kodamaUuid = ''
    let probeUuid = ''
    let callsBeforeFallbackDispatch = 0
    let probeCreated = false
    let deleted = false
    const sharedContent = (): string => activeToken + ' shared fact'
    const kodamaSeedContent = (): string => activeToken + ' kodama fact'
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const scopeUuidOf = (lastUserText: string): string =>
      /consolidate scope agent:([0-9a-f-]{36})/.exec(lastUserText)?.[1] ?? ''
    const memoryRowTexts = async (): Promise<string[]> => {
      const rows = memoryPanel.locator('li')
      const count = await rows.count().catch(() => 0)
      const texts: string[] = []
      for (let index = 0; index < count; index += 1) {
        const text =
          (await rows
            .nth(index)
            .textContent()
            .catch(() => '')) ?? ''
        texts.push(text.replace(/\s+/g, ' ').trim())
      }
      return texts
    }
    const openMemoryTab = async (): Promise<void> => {
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await expect(searchBox).toBeVisible()
    }
    const searchMemory = async (term: string): Promise<void> => {
      await openMemoryTab()
      await searchBox.fill(term)
      await expect(searchBox).toHaveValue(term)
    }
    const openConversation = async (button: Locator, mainName: string): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(page.getByRole('main', { name: mainName })).toBeVisible()
    }
    const seedRemember = async (
      composer: Locator,
      content: string,
      pillToken: string,
    ): Promise<void> => {
      const before = await transcriptText()
      const pillsBefore = await userPillCount(page, pillToken)
      const echoNeedle = 'fake-answer[[e2e:remember] [fact] ' + content
      await composer.fill('[e2e:remember] [fact] ' + content)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, pillToken)) - pillsBefore, {
          // 60s: pill admission lagged >30s under load in serial runs (cf. 61 fix).
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), echoNeedle) -
            countInTranscript(before, echoNeedle),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), '結果') - countInTranscript(before, '結果'),
          { timeout: 60_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, pillToken)).toBe(pillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      await openMemoryTab()
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      await expect
        .poll(
          async () =>
            (await memoryRowTexts()).some(
              (text) =>
                text.includes(content) && text.includes('依頼から') && text.includes('事実'),
            ),
          { timeout: 120_000, intervals: [500] },
        )
        .toBe(true)
      const row = memoryPanel.locator('li').filter({ hasText: content }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('依頼から')
      await expect(row).toContainText(content)
      const rowText = (await row.textContent().catch(() => '')) ?? ''
      expect(rowText.includes('[fact]')).toBe(false)
    }
    const createProbe119 = async (): Promise<void> => {
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(CREATE_MESSAGE)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(slugPillsBefore + 1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeShared119"')
      await expect(card.locator('pre')).toContainText('"slug": "probeshared119"')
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
      const approvalEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[Event source=approval (create_agent)]',
      )
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(
          async () =>
            countInTranscript(
              await transcriptText(),
              'fake-answer[[Event source=approval (create_agent)]',
            ) - approvalEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(kodamaComposer).toBeEnabled()
      await expect(page.getByText('すでに承認されています')).toHaveCount(0)
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      probeUuid =
        (await probeSidebarButton
          .first()
          .getAttribute('data-agent-id')
          .catch(() => null)) ?? ''
      expect(probeUuid).toMatch(UUID_RE)
      expect(probeUuid).not.toBe(kodamaUuid)
      probeCreated = true
      test.info().annotations.push({
        type: 'probe-agent-id-119',
        description: probeUuid,
      })
    }
    const assertSharedRow = async (): Promise<void> => {
      const sharedRows = memoryPanel.locator('li').filter({ hasText: sharedContent() })
      await expect(sharedRows).toHaveCount(1)
      const sharedRow = sharedRows.first()
      await expect(sharedRow).toBeVisible()
      await expect(sharedRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(sharedRow).toContainText('共有から')
      await expect(sharedRow).toContainText(sharedContent())
      await expect(sharedRow).not.toContainText('依頼から')
    }
    const assertRegRow = async (): Promise<void> => {
      const regRows = memoryPanel.locator('li').filter({ hasText: REG_CONTENT })
      await expect(regRows).toHaveCount(1)
      const regRow = regRows.first()
      await expect(regRow).toBeVisible()
      await expect(regRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(regRow).toContainText('依頼から')
      await expect(regRow).toContainText(REG_CONTENT)
    }
    const assertRegAbsentInKodama = async (): Promise<void> => {
      await searchMemory(REG_TOKEN)
      await expect(memoryPanel.locator('li').filter({ hasText: REG_TOKEN })).toHaveCount(0)
      await expect(memoryPanel.locator('li').filter({ hasText: REG_CONTENT })).toHaveCount(0)
      await expect(memoryPanel.getByText(NO_MATCH_TEXT).first()).toBeVisible()
    }
    const foundShared118 = async (): Promise<boolean> =>
      (await memoryRowTexts()).some(
        (text) =>
          text.includes(SHARED118_CONTENT) && text.includes('共有から') && text.includes('事実'),
      )
    const primarySharedPresent = async (): Promise<boolean> => {
      await searchMemory(TOKEN118)
      try {
        await expect.poll(foundShared118, { timeout: 15_000, intervals: [500] }).toBe(true)
        return true
      } catch {
        await page.reload()
        await waitTranscriptLoaded(page)
        await waitIdle(page)
        await searchMemory(TOKEN118)
        try {
          await expect.poll(foundShared118, { timeout: 15_000, intervals: [500] }).toBe(true)
          return true
        } catch {
          return false
        }
      }
    }
    const pollSharedRowWithReload = async (): Promise<void> => {
      await searchMemory(activeToken)
      const pollStart = Date.now()
      const foundShared = async (): Promise<boolean> =>
        (await memoryRowTexts()).some(
          (text) =>
            text.includes(sharedContent()) && text.includes('共有から') && text.includes('事実'),
        )
      try {
        await expect.poll(foundShared, { timeout: 30_000, intervals: [500] }).toBe(true)
      } catch {
        await page.reload()
        await waitTranscriptLoaded(page)
        await waitIdle(page)
        await searchMemory(activeToken)
        const remainingMs = Math.max(120_000 - (Date.now() - pollStart), 1_000)
        await expect.poll(foundShared, { timeout: remainingMs, intervals: [500] }).toBe(true)
      }
    }
    const fallbackConsolidateFound = async (): Promise<string> => {
      const state = await fakeState().catch(() => null)
      if (state === null) return ''
      const calls = state.calls
        .slice(callsBeforeFallbackDispatch)
        .filter((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
      const kodamaCalls = calls.filter((call) => scopeUuidOf(call.lastUserText) === kodamaUuid)
      const probeCalls = calls.filter((call) => scopeUuidOf(call.lastUserText) === probeUuid)
      const step0 = kodamaCalls.some(
        (call) =>
          call.step === 0 && call.kind === 'tool' && call.toolNames.includes('list_records'),
      )
      const step1 = kodamaCalls.some(
        (call) =>
          call.step === 1 && call.kind === 'tool' && call.toolNames.includes('shared_write'),
      )
      const step2 = kodamaCalls.some((call) => call.step === 2 && call.kind === 'text')
      const probeDone = probeCalls.some((call) => call.step === 2 && call.kind === 'text')
      // Kodama-scope step-1 tool calls only: toolNames lists offered tools, so the
      // probe job's decline step also carries shared_write (118 predicate parity).
      const sharedStep1Count = kodamaCalls.filter(
        (call) => call.step === 1 && call.kind === 'tool',
      ).length
      const allPrefix =
        calls.length > 0 && calls.every((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
      return step0 && step1 && step2 && probeDone && sharedStep1Count === 1 && allPrefix
        ? 'found'
        : ''
    }
    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const deleteProbe119 = async (): Promise<void> => {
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
      // 1. Precondition (step 1 of the flow; NO dispatch in the primary path): Kodama 記憶 tab search 'SHARED118TOKEN' must find the 共有から row from 118 exactly once (bounded poll, one reload). Capture Kodama agentId from the sidebar main button data-agent-id first. Fallback ONLY if absent on a standalone run: seed a fresh SHARED119TOKEN pair on Kodama + new probe119, dispatch ONCE with scheduled_time = next UTC midnight +1ms, poll the Kodama-scope consolidate sequence and the SHARED119TOKEN shared row, and substitute that token below. Record which path ran. Then create probe119 via the '[e2e:create] ProbeShared119 | probeshared119' approve flow unless the fallback already created it.
      kodamaUuid = (await kodamaMainButton.getAttribute('data-agent-id').catch(() => null)) ?? ''
      expect(kodamaUuid).toMatch(UUID_RE)
      test.info().annotations.push({
        type: 'kodama-agent-id-119',
        description: kodamaUuid,
      })
      const primaryPresent = await primarySharedPresent()
      if (primaryPresent) {
        test.info().annotations.push({
          type: 'path-119',
          description:
            'primary-ordered-pair: SHARED118TOKEN shared row from 118 present exactly once; no dispatch in 119',
        })
        await assertSharedRow()
      } else {
        test.info().annotations.push({
          type: 'path-119',
          description:
            'fallback-standalone: SHARED118TOKEN precondition row absent; running bounded SHARED119TOKEN seed pair + one next-midnight dispatch',
        })
        activeToken = TOKEN119
        await seedRemember(kodamaComposer, kodamaSeedContent(), activeToken)
        await createProbe119()
        await openConversation(probeSidebarButton, DISPLAY_NAME + ' との会話')
        await expect(probeComposer).toBeEnabled()
        await seedRemember(probeComposer, activeToken + ' probe fact', activeToken)
        await openConversation(kodamaSidebarButton, 'Kodama との会話')
        await waitIdle(page)
        callsBeforeFallbackDispatch = (await fakeState()).calls.length
        const nowDate = new Date()
        const nextUtcMidnightPlus1 =
          Date.UTC(
            nowDate.getUTCFullYear(),
            nowDate.getUTCMonth(),
            nowDate.getUTCDate() + 1,
            0,
            0,
            0,
            0,
          ) + 1
        const dispatch = await dispatchScheduled('17 3 * * *', nextUtcMidnightPlus1)
        const dispatchSuccess =
          typeof dispatch === 'object' && dispatch !== null && 'success' in dispatch
            ? dispatch.success
            : undefined
        const dispatchResult =
          typeof dispatch === 'object' && dispatch !== null && 'result' in dispatch
            ? dispatch.result
            : undefined
        const dispatchOutcome =
          typeof dispatchResult === 'object' &&
          dispatchResult !== null &&
          'outcome' in dispatchResult
            ? dispatchResult.outcome
            : undefined
        expect(dispatchSuccess).toBe(true)
        expect(dispatchOutcome).toBe('ok')
        test.info().annotations.push({
          type: 'dispatch-119-fallback',
          description:
            'scheduled_time=' +
            String(nextUtcMidnightPlus1) +
            ' response=' +
            JSON.stringify(dispatch),
        })
        await expect
          .poll(fallbackConsolidateFound, { timeout: 120_000, intervals: [500] })
          .toBe('found')
        const fallbackConsolidateCalls = (await fakeState()).calls
          .slice(callsBeforeFallbackDispatch)
          .filter((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
        test.info().annotations.push({
          type: 'consolidate-calls-119-fallback',
          description: fallbackConsolidateCalls
            .map(
              (call) =>
                'id=' +
                String(call.id) +
                ' step=' +
                String(call.step) +
                ' kind=' +
                call.kind +
                ' scope=' +
                scopeUuidOf(call.lastUserText),
            )
            .join('; '),
        })
        await pollSharedRowWithReload()
        await assertSharedRow()
      }
      if (!probeCreated) {
        await openConversation(kodamaSidebarButton, 'Kodama との会話')
        await createProbe119()
      }

      // 2. Seed probe119 own-scope record '[e2e:remember] [fact] REG119TOKEN probe own fact' from the probe119 conversation: poll pill delta +1 before waitIdle, waitIdle, poll probe119 記憶 row (事実/依頼から, within 120s). No dispatch after seeding.
      await openConversation(probeSidebarButton, DISPLAY_NAME + ' との会話')
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await seedRemember(probeComposer, REG_CONTENT, REG_TOKEN)

      // 3. Readable-scope visibility: probe119 tab finds the SHARED row (共有から) and its own REG119 row; Kodama tab finds the SHARED row exactly once and REG119TOKEN absent (exact no-match text over the loaded set - foreign own-scope stays excluded).
      await searchMemory(activeToken)
      await assertSharedRow()
      await searchMemory(REG_TOKEN)
      await assertRegRow()
      await openConversation(kodamaSidebarButton, 'Kodama との会話')
      await searchMemory(activeToken)
      await assertSharedRow()
      await assertRegAbsentInKodama()

      // 4. Own-scope regression + ordering: Kodama tab unfiltered (clear search) shows both the kodama seed row (依頼から) and the shared row (共有から), the 50-row banner is absent, and the shared row sorts above the kodama seed row (relative order of these two token rows only); then reload once and re-read the token searches.
      await searchMemory('')
      await expect
        .poll(
          async () => {
            const texts = await memoryRowTexts()
            const sharedIdx = texts.findIndex(
              (text) => text.includes(sharedContent()) && text.includes('共有から'),
            )
            const kodamaIdx = texts.findIndex(
              (text) => text.includes(kodamaSeedContent()) && text.includes('依頼から'),
            )
            return sharedIdx >= 0 && kodamaIdx >= 0 ? 'found' : ''
          },
          { timeout: 30_000, intervals: [500] },
        )
        .toBe('found')
      const unfilteredTexts = await memoryRowTexts()
      const sharedIdx = unfilteredTexts.findIndex(
        (text) => text.includes(sharedContent()) && text.includes('共有から'),
      )
      const kodamaIdx = unfilteredTexts.findIndex(
        (text) => text.includes(kodamaSeedContent()) && text.includes('依頼から'),
      )
      expect(sharedIdx).toBeGreaterThanOrEqual(0)
      expect(kodamaIdx).toBeGreaterThanOrEqual(0)
      expect(sharedIdx).toBeLessThan(kodamaIdx)
      const sharedRowUnfiltered = memoryPanel
        .locator('li')
        .filter({ hasText: sharedContent() })
        .first()
      await expect(sharedRowUnfiltered).toBeVisible()
      await expect(sharedRowUnfiltered.getByText('事実', { exact: true })).toBeVisible()
      await expect(sharedRowUnfiltered).toContainText('共有から')
      const kodamaSeedRowUnfiltered = memoryPanel
        .locator('li')
        .filter({ hasText: kodamaSeedContent() })
        .first()
      await expect(memoryPanel.locator('li').filter({ hasText: kodamaSeedContent() })).toHaveCount(
        1,
      )
      await expect(kodamaSeedRowUnfiltered).toBeVisible()
      await expect(kodamaSeedRowUnfiltered.getByText('事実', { exact: true })).toBeVisible()
      await expect(kodamaSeedRowUnfiltered).toContainText('依頼から')
      await expect(memoryPanel.getByText(BANNER_TEXT)).toHaveCount(0)
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await openConversation(kodamaSidebarButton, 'Kodama との会話')
      await searchMemory(activeToken)
      await assertSharedRow()
      await assertRegAbsentInKodama()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Cleanup finally: delete probe119 if created (poll 削除待ち; never Kodama), close settings, deny any still-pending probe119 card, reset fake control. Never dispatch again in 119 (primary path: never at all); never delete Kodama.
      try {
        if (!deleted) {
          await openAgentsSection()
          if ((await probeRow.count().catch(() => 0)) > 0) {
            await deleteProbe119()
          }
        }
      } catch {
        // Best-effort delete only; the original failure stays the signal.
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
          await waitIdle(page, 60_000).catch(() => {})
        }
      } catch {
        // Best-effort close/deny only.
      }
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup must have deleted probe119 (polled 削除待ち inside deleteProbe119).
    expect(deleted).toBe(true)
    // Post-cleanup re-asserts: Kodama 共有から row still present exactly once (shared row is independent of probe119, which contributed no source in the primary path), and the sidebar is back to Kodama メイン + Memory only.
    await openConversation(kodamaSidebarButton, 'Kodama との会話')
    await searchMemory(activeToken)
    await assertSharedRow()
    await expect
      .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [500] })
      .toBe(0)
    await expect(kodamaSidebarButton).toContainText('メイン')
    await expect(memorySidebarButton.first()).toBeVisible()
    await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })
})
