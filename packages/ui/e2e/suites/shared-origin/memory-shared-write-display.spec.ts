import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  dispatchScheduled,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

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
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const rememberSwitch = memoryPanel.getByRole('switch', { name: '会話中の記憶の保存' })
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
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(rememberSwitch).toBeChecked()
      await expect(rememberSwitch).toBeEnabled()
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

      await seedRemember(kodamaComposer, KODAMA_CONTENT)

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

      await pollSharedRowWithReload()
      await assertSharedRow()
      await assertKodamaOwnRow()
      await assertProbeFactAbsentInKodama()
      await waitIdle(page)

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await searchMemory(TOKEN)
      await assertSharedRow()
      await assertKodamaOwnRow()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        if (!deleted) {
          await openAgentsSection()
          if ((await probeRow.count().catch(() => 0)) > 0) {
            await deleteProbe118()
          }
        }
      } catch {}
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
      } catch {}
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    expect(deleted).toBe(true)
    await openConversation(kodamaSidebarButton, 'Kodama との会話')
    await searchMemory(TOKEN)
    await assertSharedRow()
    await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })
})
