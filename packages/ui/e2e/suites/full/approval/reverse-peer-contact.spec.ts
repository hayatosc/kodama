import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'
import { setConfirmation } from '../../../support/confirmation.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'proberev110'
const DISPLAY_NAME = 'ProbeRev110'
const MESSAGE = '[e2e:create] ProbeRev110 | proberev110'
const HEADING = 'create_agent の実行に承認が必要です'
const TOKEN = 'REVERSETOKEN'
const CONTACT_MESSAGE = '[e2e:contact] assistant | Please reply REVERSETOKEN'
const PROBE_ECHO_PREFIX = 'fake-answer[[e2e:contact] assistant | Please reply REVERSETOKEN]'
const PEER_ECHO_PREFIX = 'fake-answer[[Message from agent'
const CONTACT_SUMMARY_PREFIX = 'contact_agent · Kodama · 返信あり'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'

test.describe.serial('3. 5. Conversation - approvals (reverse peer contact)', () => {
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
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('REVERSE PEER CONTACT probe->Kodama: peer item in Kodama, sender notification+badge on probe, receiver activity clean', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'できること' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const contactSwitch = toolsPanel.getByRole('switch', { name: '他のエージェントとの連携' })
    const standard = toolsPanel.getByRole('radio', { name: '重要な操作のみ確認する' })
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const contactCard = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'contact_agent' })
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
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let deleted = false
    let probeSwitchRestored = false
    let kodamaSwitchVerified = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const approvalEchoCount = async (): Promise<number> =>
      countInTranscript(
        await transcriptText(),
        'fake-answer[[Event source=approval (create_agent)]',
      )
    const rowText = async (button: typeof probeSidebarButton): Promise<string> =>
      (
        (await button
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).replace(/\s+/g, '')
    const activityTexts = async (): Promise<string[]> =>
      (
        await activityFeed
          .locator('li')
          .allTextContents()
          .catch(() => [])
      ).map((text) => text.replace(/\s+/g, ' ').trim())
    const assistantBubbleTexts = async (): Promise<string[]> =>
      transcript
        .locator('[data-role="assistant"]:not([data-streaming])')
        .allTextContents()
        .catch(() => [])
    const assistantBubbleCountContaining = async (needle: string): Promise<number> =>
      (await assistantBubbleTexts()).filter((text) => text.includes(needle)).length
    const peerTexts = async (): Promise<string[]> =>
      (
        await transcript
          .locator('[data-role="peer"]')
          .allTextContents()
          .catch(() => [])
      ).map((text) => text.replace(/\s+/g, ' ').trim())
    const peerCountContaining = async (needle: string): Promise<number> =>
      (await peerTexts()).filter((text) => text.includes(needle)).length
    const contactSummaryCount = async (): Promise<number> =>
      (
        await transcript
          .locator('summary')
          .allTextContents()
          .catch(() => [])
      ).filter((text) => text.replace(/\s+/g, ' ').trim().startsWith(CONTACT_SUMMARY_PREFIX)).length
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
    }
    const openDetailsTab = async (): Promise<void> => {
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible({
        timeout: 30_000,
      })
    }
    const openConversation = async (button: typeof probeSidebarButton): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    const restoreProbeContactSwitch = async (): Promise<void> => {
      if ((await probeSidebarButton.count().catch(() => 0)) === 0) return
      await openConversation(probeSidebarButton)
      await openToolsTab()
      await setConfirmation(toolsPanel, 'standard')
      probeSwitchRestored = true
    }
    const verifyKodamaContactBaseline = async (): Promise<void> => {
      await openConversation(kodamaSidebarButton)
      await openToolsTab()
      await expect(contactSwitch).toBeChecked()
      await expect(standard).toBeChecked()
      kodamaSwitchVerified = true
    }
    const deleteProbe110 = async (): Promise<void> => {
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
      await openToolsTab()
      await expect(contactSwitch).toBeEnabled()
      await expect(contactSwitch).toBeChecked()
      await expect(standard).toBeChecked()
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeRev110"')
      await expect(card.locator('pre')).toContainText('"slug": "proberev110"')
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
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await openDetailsTab()
      const kodamaActivityBaseline = await activityTexts()
      const kodamaPeerTextsBefore = await peerTexts()
      const kodamaPeerBefore = await peerCountContaining('· hop 1')
      const kodamaPeerEchoBubblesBefore = await assistantBubbleCountContaining(PEER_ECHO_PREFIX)
      const kodamaTokenPillsBefore = await userPillCount(page, TOKEN)

      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'ProbeRev110 との会話' })).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await openDetailsTab()
      const probeActivityBaseline = await activityTexts()
      await openToolsTab()
      await expect(contactSwitch).toBeEnabled()
      await expect(contactSwitch).toBeChecked()
      await expect(standard).toBeChecked()
      await setConfirmation(toolsPanel, 'allow')

      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const probeEchoBubblesBefore = await assistantBubbleCountContaining(PROBE_ECHO_PREFIX)
      const contactSummaryBefore = await contactSummaryCount()
      await probeComposer.fill(CONTACT_MESSAGE)
      await probeComposer.press('Enter')
      await expect
        .poll(async () => (await contactSummaryCount()) - contactSummaryBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - tokenPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(contactCard).toHaveCount(0)
      await expect(transcript.getByText('· Kodama · 返信あり').first()).toBeVisible()
      expect(await contactSummaryCount()).toBe(contactSummaryBefore + 1)
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PROBE_ECHO_PREFIX)) - probeEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)

      await openDetailsTab()
      let probeContactRow = ''
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            const fresh = current.filter((row) => !probeActivityBaseline.includes(row))
            const hits = fresh.filter((row) =>
              /依頼: Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./.test(row),
            )
            probeContactRow = hits[0] ?? ''
            return hits.length
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(1)
      expect(probeContactRow).toContain('依頼:')
      expect(probeContactRow).toContain(': succeeded.')
      test.info().annotations.push({
        type: 'sender-contact-activity-row-110',
        description:
          'ProbeRev110 (sender) activity contact row, baseline-delta exactly +1 (live-pinned wording): ' +
          JSON.stringify(probeContactRow),
      })
      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect
        .poll(async () => (await rowText(probeSidebarButton)).includes('未読1件'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      expect((await rowText(probeSidebarButton)).includes('未読数不明')).toBe(false)
      test.info().annotations.push({
        type: 'sender-badge-state-110',
        description:
          'ProbeRev110 row after returning to Kodama (sender notification acknowledged read-on-open): ' +
          JSON.stringify((await rowText(probeSidebarButton)).slice(0, 200)),
      })
      await expect
        .poll(async () => (await rowText(kodamaSidebarButton)).includes('未読'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(kodamaSidebarButton).toContainText('稼働中')
      await expect(kodamaComposer).toBeEnabled()

      await openDetailsTab()
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            return (
              JSON.stringify([...current].sort()) ===
              JSON.stringify([...kodamaActivityBaseline].sort())
            )
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(true)
      const kodamaActivityNow = await activityTexts()
      expect(
        kodamaActivityNow.some(
          (row) =>
            /依頼: Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./.test(row) &&
            !kodamaActivityBaseline.includes(row),
        ),
      ).toBe(false)
      test.info().annotations.push({
        type: 'receiver-activity-clean-110',
        description:
          'Kodama アクティビティ unchanged vs post-creation baseline (set equality): baseline=' +
          JSON.stringify(kodamaActivityBaseline) +
          ' now=' +
          JSON.stringify(kodamaActivityNow) +
          ' (receiver gets a peer transcript item only, no sender notification)',
      })

      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => (await peerCountContaining('· hop 1')) - kodamaPeerBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PEER_ECHO_PREFIX)) - kodamaPeerEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(transcript.getByText('· hop 1').first()).toBeVisible()
      const freshPeers = (await peerTexts()).filter(
        (text) => text.includes('· hop 1') && !kodamaPeerTextsBefore.includes(text),
      )
      expect(freshPeers).toHaveLength(1)
      expect(freshPeers[0]).toContain('ProbeRev110')
      expect(freshPeers[0]).toContain('· hop 1')
      expect(countInTranscript(freshPeers[0] ?? '', 'Please reply REVERSETOKEN')).toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(kodamaTokenPillsBefore)
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible({
        timeout: 30_000,
      })
      await expect
        .poll(async () => (await peerCountContaining('· hop 1')) - kodamaPeerBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PEER_ECHO_PREFIX)) - kodamaPeerEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(kodamaTokenPillsBefore)
      await openDetailsTab()
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            return (
              JSON.stringify([...current].sort()) ===
              JSON.stringify([...kodamaActivityBaseline].sort())
            )
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(true)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        await restoreProbeContactSwitch()
      } catch {}
      try {
        await verifyKodamaContactBaseline()
      } catch {}
      try {
        await deleteProbe110()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
        await expect
          .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
          .toBe(0)
        await expect(kodamaSidebarButton).toContainText('メイン')
        await expect(memorySidebarButton).toContainText('Memory agent')
      } catch {}
      try {
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {}
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    expect(probeSwitchRestored).toBe(true)
    expect(kodamaSwitchVerified).toBe(true)
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
    await expect(contactCard).toHaveCount(0)
  })
})
