/**
 * MEMORY ORIGIN 共有から end-to-end: seed two agents, one dispatch, fake
 * shared_write, row in Kodama 記憶 tab (Scenario 118 / Appendix 121 step 2).
 *
 * Ordered-pair contract with 119: this spec runs FIRST in the dedicated
 * shared stack (playwright.config.ts (KODAMA_E2E_SUITE=shared-origin), UI 5182 / agents 5195 /
 * fake 4018, testMatch for e2e/shared-origin/, 118 sorts before 119, ONE
 * stack per run, state shared within the run). This spec deletes its probe
 * (probe118) in cleanup, but the SHARED118TOKEN shared:global row
 * intentionally persists in the stack for 119's ordered-pair precondition;
 * 119 must not dispatch again in its primary path (a same-day second
 * dispatch would dedupe to this settled consolidate job).
 *
 * Seam (supervisor-side, already landed; this spec only consumes it):
 * AgentService.memories() lists readable scopes (own agent scope plus the
 * configured shared spaces, default ['global']) interleaved newest-first
 * under one combined cursor; foreign agent scopes stay excluded. Fake
 * shared-write (e2e/fake-provider.ts only): remember jobs whose content
 * contains a SHAREDnnTOKEN are captured (agentId + recomputed record id
 * from the prompt fields); a Kodama-scope consolidate job whose
 * list_records output cross-checks the captured Kodama id emits
 * shared_write{space:'global', kind:'fact', content:'<TOKEN> shared fact',
 * importance:0.5, sourceIds:[kodamaListId, probeCapturedId]} at step 1
 * (step 0 list_records). If capture/cross-check fails it falls through to
 * the normal consolidate decline - the materialized 共有から row asserted
 * below is the proof, never tool rows alone.
 *
 * Spike evidence placeholders (filled from the supervisor shared-config
 * run; NOT spiked in-session, see below):
 * - Dispatch response: expected shape pinned from 109
 *   ({success:true, result:{outcome:'ok'}}; the runtime annotation
 *   'dispatch-118' records the verbatim response JSON).
 * - shared_write outcome: step-2 tool-output text 'applied <id>' vs
 *   'rejected: <reason>' is recorded in the runtime annotations when
 *   visible; fake __state does not expose emitted tool output, so the
 *   annotation records the transcript search result and the assertions
 *   fail loud on a missing 共有から row if the write was rejected.
 *   SPIKE EVIDENCE PLACEHOLDER: the applied/rejected text from the first
 *   shared-config run goes here verbatim (rejected means
 *   capture/seeding is wrong - repair capture, never weaken).
 * - Consolidate call ids/steps for both scopes: runtime annotation
 *   'consolidate-calls-118'.
 *
 * In-session verification note: locators were verified via
 * generator_setup_page on the full-suite stack WITHOUT
 * dispatching scheduled() there - a dispatch from this session would hit
 * the wrong stack, not the shared-origin stack, so the dispatch /
 * shared_write legs could not be spiked in-session. Verified in session:
 * Kodama composer, ツール tab remember switch checked+disabled with
 * 許可 selected, 記憶 tab searchbox (記憶を検索), sidebar main button
 * data-agent-id present. The dispatch and shared_write legs run only
 * under playwright.config.ts with KODAMA_E2E_SUITE=shared-origin
 * (supervisor-run); this spec is therefore NOT fixme, and no assertion
 * is weakened for the in-session gap.
 *
 * Token discipline: every memory assertion is scoped to SHARED118TOKEN
 * rows; never global memory counts. Exactly ONE dispatch in this spec.
 * Never networkidle; pill polls before waitIdle guard false idle.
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

const TOKEN = 'SHARED118TOKEN'
const KODAMA_CONTENT = 'SHARED118TOKEN kodama fact'
const PROBE_CONTENT = 'SHARED118TOKEN probe fact'
const SHARED_CONTENT = 'SHARED118TOKEN shared fact'
const SLUG = 'probeshared118'
const DISPLAY_NAME = 'ProbeShared118'
const CREATE_MESSAGE = '[e2e:create] ProbeShared118 | probeshared118'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const NO_MATCH_TEXT = '表示中の記憶に一致するものがありません'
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
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('118 MEMORY ORIGIN 共有から end-to-end: seed two agents, one dispatch, fake shared_write, row in Kodama 記憶 tab', async () => {
    test.setTimeout(900_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const rememberSwitch = toolsPanel.getByRole('switch', { name: 'remember', exact: true })
    const rememberSelect = toolsPanel.getByRole('combobox', {
      name: 'remember の方針',
      exact: true,
    })
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'メイン' })
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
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
    let kodamaUuid = ''
    let probeUuid = ''
    let callsBeforeDispatch = 0
    let deleted = false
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
    const seedRemember = async (composer: Locator, content: string): Promise<void> => {
      const before = await transcriptText()
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoNeedle = 'fake-answer[[e2e:remember] [fact] ' + content
      await composer.fill('[e2e:remember] [fact] ' + content)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - pillsBefore, {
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
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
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
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
    }
    const assertSharedRow = async (): Promise<void> => {
      const sharedRows = memoryPanel.locator('li').filter({ hasText: SHARED_CONTENT })
      await expect(sharedRows).toHaveCount(1)
      const sharedRow = sharedRows.first()
      await expect(sharedRow).toBeVisible()
      await expect(sharedRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(sharedRow).toContainText('共有から')
      await expect(sharedRow).toContainText(SHARED_CONTENT)
      await expect(sharedRow).not.toContainText('依頼から')
      await expect
        .poll(async () => (await sharedRow.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
    }
    const assertKodamaOwnRow = async (): Promise<void> => {
      const ownRows = memoryPanel.locator('li').filter({ hasText: KODAMA_CONTENT })
      await expect(ownRows).toHaveCount(1)
      const ownRow = ownRows.first()
      await expect(ownRow).toBeVisible()
      await expect(ownRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(ownRow).toContainText('依頼から')
      await expect(ownRow).toContainText(KODAMA_CONTENT)
    }
    const assertProbeFactAbsentInKodama = async (): Promise<void> => {
      await searchMemory(PROBE_CONTENT)
      await expect(memoryPanel.locator('li').filter({ hasText: PROBE_CONTENT })).toHaveCount(0)
      await expect(memoryPanel.getByText(NO_MATCH_TEXT).first()).toBeVisible()
    }
    const pollSharedRowWithReload = async (): Promise<void> => {
      await searchMemory(TOKEN)
      const pollStart = Date.now()
      const foundShared = async (): Promise<boolean> =>
        (await memoryRowTexts()).some(
          (text) =>
            text.includes(SHARED_CONTENT) && text.includes('共有から') && text.includes('事実'),
        )
      try {
        await expect.poll(foundShared, { timeout: 30_000, intervals: [500] }).toBe(true)
      } catch {
        await page.reload()
        await waitTranscriptLoaded(page)
        await waitIdle(page)
        await searchMemory(TOKEN)
        const remainingMs = Math.max(120_000 - (Date.now() - pollStart), 1_000)
        await expect.poll(foundShared, { timeout: remainingMs, intervals: [500] }).toBe(true)
      }
    }
    const consolidateFound = async (): Promise<string> => {
      const state = await fakeState().catch(() => null)
      if (state === null) return ''
      const calls = state.calls
        .slice(callsBeforeDispatch)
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
      // toolNames lists OFFERED tools (shared_write offered on every curator call,
      // including the probe job's decline), so count Kodama-scope step-1 tool calls
      // only; the materialized 共有から row below is the shared_write proof.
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
    const deleteProbe118 = async (): Promise<void> => {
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
      // 1. Enable nothing (remember locked baseline verified in Kodama ツール tab: switch checked+disabled, policy 許可, never toggle locked tools); capture Kodama agentId from the sidebar main button data-agent-id for fakeState scope assertions; fresh-stack baseline: zero consolidate calls and no SHARED118TOKEN memory row yet.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
      await expect(rememberSwitch).toBeChecked()
      await expect(rememberSwitch).toBeDisabled()
      await expect(rememberSelect).toBeEnabled()
      await expect(rememberSelect).toHaveValue('allow')
      kodamaUuid = (await kodamaMainButton.getAttribute('data-agent-id').catch(() => null)) ?? ''
      expect(kodamaUuid).toMatch(UUID_RE)
      test.info().annotations.push({
        type: 'kodama-agent-id-118',
        description: kodamaUuid,
      })
      expect(
        (await fakeState()).calls.filter((call) => call.lastUserText.includes('Job: consolidate')),
      ).toHaveLength(0)
      await searchMemory(TOKEN)
      await expect(memoryPanel.locator('li').filter({ hasText: TOKEN })).toHaveCount(0)

      // 2. Seed Kodama record '[e2e:remember] [fact] SHARED118TOKEN kodama fact' from Kodama: poll pill delta +1 before waitIdle (false-idle guard), waitIdle, poll Kodama 記憶 row (事実/依頼から, within 120s); the [fact] marker is stripped by the fake and must never reach the stored record.
      await seedRemember(kodamaComposer, KODAMA_CONTENT)

      // 3. Create probe118 via '[e2e:create] ProbeShared118 | probeshared118' approve flow (56/57 techniques): poll pill delta +1 before waitIdle, waitIdle, approval card heading 'create_agent の実行に承認が必要です' with slug in args, 承認, poll resume echo delta +1 and sidebar row within 60s.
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
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeShared118"')
      await expect(card.locator('pre')).toContainText('"slug": "probeshared118"')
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
      test.info().annotations.push({
        type: 'probe-agent-id-118',
        description: probeUuid,
      })

      // 4. From the probe118 conversation seed '[e2e:remember] [fact] SHARED118TOKEN probe fact' ('ProbeShared118にメッセージ'): poll probe pill delta +1 before waitIdle, waitIdle in probe, poll probe 記憶 row (事実/依頼から); then Kodama tab must NOT show the probe fact body before any shared write exists.
      await openConversation(probeSidebarButton, DISPLAY_NAME + ' との会話')
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await seedRemember(probeComposer, PROBE_CONTENT)
      await openConversation(kodamaSidebarButton, 'Kodama との会話')
      await assertProbeFactAbsentInKodama()

      // 5. Back to Kodama, waitIdle + settled (no Kodama/Memory turn in flight), then dispatchScheduled('17 3 * * *', Date.now()+1) exactly ONCE and assert the 109 success shape ({success:true, result:{outcome:'ok'}}); capture the fakeState baseline count immediately before dispatch. From here send NOTHING to either agent until the jobs settle.
      await waitIdle(page)
      expect(
        (await fakeState()).calls.filter((call) => call.lastUserText.includes('Job: consolidate')),
      ).toHaveLength(0)
      callsBeforeDispatch = (await fakeState()).calls.length
      const dispatch = await dispatchScheduled('17 3 * * *', Date.now() + 1)
      const dispatchSuccess =
        typeof dispatch === 'object' && dispatch !== null && 'success' in dispatch
          ? dispatch.success
          : undefined
      const dispatchResult =
        typeof dispatch === 'object' && dispatch !== null && 'result' in dispatch
          ? dispatch.result
          : undefined
      const dispatchOutcome =
        typeof dispatchResult === 'object' && dispatchResult !== null && 'outcome' in dispatchResult
          ? dispatchResult.outcome
          : undefined
      expect(dispatchSuccess).toBe(true)
      expect(dispatchOutcome).toBe('ok')
      test.info().annotations.push({
        type: 'dispatch-118',
        description: JSON.stringify(dispatch),
      })

      // 6. Poll fakeState (baseline-delta slice from the pre-dispatch count, bounded 120s) for the consolidate sequence: Kodama-scope step0 list_records (kind tool), step1 shared_write offered (kind tool), step2 text; probe-scope job settles at step2 text; exactly ONE shared_write step-1 call in the slice; every consolidate lastUserText contains 'Job: consolidate scope agent:'. Record call ids/steps and any visible shared_write applied/rejected outcome text in annotations (rejected means capture/seeding is wrong - the missing-row assertions in step 7 then fail loud, never weakened).
      await expect.poll(consolidateFound, { timeout: 120_000, intervals: [500] }).toBe('found')
      const consolidateCalls = (await fakeState()).calls
        .slice(callsBeforeDispatch)
        .filter((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
      test.info().annotations.push({
        type: 'consolidate-calls-118',
        description: consolidateCalls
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
      // Kodama-scope step-1 tool calls only: the probe job's step-1 is a decline whose
      // offered toolNames also include shared_write (offered != emitted).
      expect(
        consolidateCalls.filter(
          (call) =>
            call.step === 1 &&
            call.kind === 'tool' &&
            scopeUuidOf(call.lastUserText) === kodamaUuid,
        ),
      ).toHaveLength(1)
      const transcriptNow = await transcriptText()
      const rejectedAt = transcriptNow.indexOf('rejected:')
      const appliedAt = transcriptNow.indexOf('applied ')
      test.info().annotations.push({
        type: 'shared-write-outcome-118',
        description:
          'Kodama transcript shared_write mentions=' +
          String(countInTranscript(transcriptNow, 'shared_write')) +
          ' rejectedAt=' +
          String(rejectedAt) +
          ' appliedAt=' +
          String(appliedAt) +
          (rejectedAt >= 0
            ? ' snippet=' + transcriptNow.slice(Math.max(rejectedAt - 40, 0), rejectedAt + 120)
            : ' (tool output not visible in Kodama transcript or fake __state; the materialized row in step 7 is the discriminator)'),
      })
      await waitIdle(page)

      // 7. Display assertions: poll Kodama 記憶 tab search 'SHARED118TOKEN' (bounded 120s, one reload mid-window allowed) for exactly one shared row - kind 事実 + origin 共有から + content 'SHARED118TOKEN shared fact'; Kodama own row still listed exactly once (事実/依頼から); probe fact body absent from Kodama tab (exact no-match text over the loaded set).
      await pollSharedRowWithReload()
      await assertSharedRow()
      await assertKodamaOwnRow()
      await assertProbeFactAbsentInKodama()
      await waitIdle(page)

      // 8. Reload once and re-read: shared row exactly once and Kodama own row exactly once persist after reload (SPEC section 10.6); no connection-error screen, no page errors.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await searchMemory(TOKEN)
      await assertSharedRow()
      await assertKodamaOwnRow()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Cleanup finally: delete probe118 if it was created (poll 削除待ち + に削除; never Kodama), close settings, deny any still-pending probe118 card, reset fake control. NO second dispatch; Kodama is untouched.
      try {
        if (!deleted) {
          await openAgentsSection()
          if ((await probeRow.count().catch(() => 0)) > 0) {
            await deleteProbe118()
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
    // Reached only when the step assertions passed: cleanup must have deleted probe118 (polled 削除待ち inside deleteProbe118).
    expect(deleted).toBe(true)
    // Post-cleanup re-assert (plan step 7): the 共有から row is independent of the deleted source agent and still appears exactly once in Kodama 記憶 tab.
    await openConversation(kodamaSidebarButton, 'Kodama との会話')
    await searchMemory(TOKEN)
    await assertSharedRow()
    await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })
})
