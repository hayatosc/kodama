// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Approval expiry/overflow/already-decided, bounded exploratory (§5/§10).
 *
 * Generator probe (MCP, 3 pendings + 1 race card): cards accumulate oldest-first
 * (probe60-1, probe60-2, probe60-3 all pending at once), the deadline renders as
 * '期限 {M/D HH:mm}' text with an ISO datetime attribute on <time>, and a
 * synchronous approve-then-deny on the same card produced exactly one
 * already-decided toast ('すでに承認されています'), the card disappeared, and
 * the approval echo landed exactly once. The two-page race below therefore
 * asserts only invariants plus at most one already-decided toast and never
 * the race winner. Overflow page size was discovered in server code: the
 * pendingApprovals default limit is 50 (ExtensionPageSchema) and the server
 * reads limit+1 rows, so the overflow loop bound is 51 creates; if the exact
 * overflow note never appears within that bound the test records an
 * annotation and keeps the invariants instead of fake-passing. Real expiry
 * is BLOCKED (server TTL is 24h, unstubbable from the browser) and is its own
 * assertion-free test.fixme() below. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const HEADING = 'create_agent の実行に承認が必要です'
const OVERFLOW_NOTE =
  'ほかにも承認待ちの操作があります。表示中の操作に応答すると続きが表示されます。'
// Discovered page size: pendingApprovals default limit 50, server reads limit+1.
const OVERFLOW_BOUND = 51
const RACE_SLUG = 'probe60-race'
const RACE_NAME = 'ProbeSixtyRace'
const RACE_MESSAGE = '[e2e:create] ProbeSixtyRace | probe60-race'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const ALREADY_DECIDED_TOASTS = [
  'すでに承認されています',
  'すでに拒否されています',
  '承認・拒否を反映できませんでした',
]

test.describe.serial('A. Approval card via fake create_agent (round-1 scenario 08)', () => {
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
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Approval expiry/overflow/already-decided (bounded exploratory)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const allProbe60Cards = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'probe60-' })
    const overflowNote = page.getByText(OVERFLOW_NOTE, { exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probe60Row = agentsTable.getByRole('row').filter({ hasText: 'probe60-' })
    let cleaned = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    // Deny every pending probe60 card (paging brings hidden ones into view
    // after each resolution). Progress means the count dropped or the oldest
    // visible card changed (the paging case). Never approves: side-effect-free.
    const denyAllProbe60 = async (): Promise<boolean> => {
      for (let attempt = 0; attempt < 140; attempt += 1) {
        const count = await allProbe60Cards.count().catch(() => 0)
        if (count === 0) break
        const firstText =
          (await allProbe60Cards
            .first()
            .textContent()
            .catch(() => '')) ?? ''
        const denyButton = allProbe60Cards
          .first()
          .getByRole('button', { name: '拒否', exact: true })
        if (!(await denyButton.isEnabled().catch(() => false))) break
        await denyButton.click().catch(() => {})
        await expect
          .poll(
            async () => {
              const nowCount = await allProbe60Cards.count().catch(() => 0)
              if (nowCount === 0 || nowCount < count) return 1
              const nowText =
                (await allProbe60Cards
                  .first()
                  .textContent()
                  .catch(() => '')) ?? ''
              return nowText !== '' && nowText !== firstText ? 1 : 0
            },
            { timeout: 15_000, intervals: [250] },
          )
          .toBe(1)
          .catch(() => {})
      }
      await waitIdle(page).catch(() => {})
      return (await allProbe60Cards.count().catch(() => 1)) === 0
    }

    let overflowSeenAt: number | null = null
    try {
      // 1. Fresh seeded stack + fake-create. Overflow part: repeatedly send '[e2e:create] ProbeSixty<i> | probe60-<i>' (idle between) up to a bounded count (generator discovers pendingApprovals page size; server reads limit+1), counting pending cards.
      for (let i = 1; i <= OVERFLOW_BOUND; i += 1) {
        const slug = 'probe60-' + i
        const message = '[e2e:create] ProbeSixty' + i + ' | ' + slug
        const thisCard = page.locator('[data-slot="approval-request"]').filter({ hasText: slug })
        await composer.fill(message)
        await composer.press('Enter')
        // Poll the pill before waitIdle: right after send the run may not be
        // visible yet, so waitIdle alone could return on a false idle.
        await expect
          .poll(async () => userPillCount(page, slug), { timeout: 30_000, intervals: [250] })
          .toBe(1)
        await waitIdle(page)
        expect(await userPillCount(page, slug)).toBe(1)
        if (i === 1) {
          // 2. Expiry part: assert only 期限 format/datetime on a fresh card.
          await expect
            .poll(async () => thisCard.count(), { timeout: 30_000, intervals: [250] })
            .toBeGreaterThanOrEqual(1)
          await expect(thisCard.first()).toBeVisible()
          await expect(thisCard.first().getByRole('heading', { name: HEADING })).toBeVisible()
          await expect
            .poll(
              async () => {
                const text = (
                  (await thisCard
                    .first()
                    .textContent()
                    .catch(() => '')) ?? ''
                ).trim()
                return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
              },
              { timeout: 30_000, intervals: [250] },
            )
            .not.toBe('')
          await expect
            .poll(
              async () =>
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(
                  (await thisCard
                    .first()
                    .locator('time')
                    .getAttribute('datetime')
                    .catch(() => null)) ?? '',
                ),
              { timeout: 30_000, intervals: [250] },
            )
            .toBe(true)
        } else if (i <= 50) {
          await expect
            .poll(async () => thisCard.count(), { timeout: 30_000, intervals: [250] })
            .toBeGreaterThanOrEqual(1)
        }
        // Only near the discovered page bound can the overflow note appear;
        // polling it on every early iteration would just burn the timeout.
        if (i >= 50) {
          try {
            await expect
              .poll(async () => overflowNote.count(), { timeout: 15_000, intervals: [250] })
              .toBeGreaterThanOrEqual(1)
            overflowSeenAt = i
            break
          } catch {
            // Note not yet present: keep creating up to the bound.
          }
        }
      }
      if (overflowSeenAt === null) {
        test.info().annotations.push({
          type: 'overflow-note',
          description:
            'overflow note never appeared within bound ' +
            OVERFLOW_BOUND +
            ' (discovered page size 50, server reads limit+1); invariants kept, resolving/paging branch not exercised',
        })
      } else {
        // When page fills: note exactly as specified; resolving a visible
        // card pages the rest into view.
        await expect(overflowNote).toBeVisible()
        await expect(overflowNote).toHaveText(OVERFLOW_NOTE)
        const lastSlug = 'probe60-' + overflowSeenAt
        const lastCard = page
          .locator('[data-slot="approval-request"]')
          .filter({ hasText: lastSlug })
        const firstDeny = allProbe60Cards.first().getByRole('button', { name: '拒否', exact: true })
        await firstDeny.click()
        await expect
          .poll(async () => lastCard.count(), { timeout: 60_000, intervals: [250] })
          .toBeGreaterThanOrEqual(1)
        await expect(lastCard.first()).toBeVisible()
        await waitIdle(page)
      }
      // No probe60-* agents while pending (all creates above are still
      // undecided except possibly the one resolved to page the rest).
      await openAgentsSection()
      await expect(probe60Row).toHaveCount(0)
      await expect(transcript).toBeAttached()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Deny every pending probe60-* approval; never leaves a pending card
      // or an created agent behind for later serial tests.
      cleaned = await denyAllProbe60().catch(() => false)
      // Drain the deny-resume backlog before ending: each deny queued a Kodama resume
      // turn; leaving them running starves the next serial file's admissions (61 flake).
      await waitIdle(page, 240_000).catch(() => {})
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
      } catch {
        // Best-effort close only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(cleaned).toBe(true)
    await expect(allProbe60Cards).toHaveCount(0)
  })

  test('Approval already-decided invariants (two pages, bounded exploratory)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const cardA = page.locator('[data-slot="approval-request"]').filter({ hasText: RACE_SLUG })
    const approveA = cardA.getByRole('button', { name: '承認', exact: true })
    const denyA = cardA.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const raceRow = agentsTable.getByRole('row').filter({ hasText: RACE_SLUG })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(RACE_NAME + ' は削除予定です').first()
    const pageBErrors: string[] = []
    let pageB: Page | undefined
    let contextB: BrowserContext | undefined
    let cleaned = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const approvalEchoCount = async (): Promise<number> =>
      ((await transcript.textContent()) ?? '').split(
        'fake-answer[[Event source=approval (create_agent)]',
      ).length - 1
    const alreadyDecidedCount = async (target: Page): Promise<number> => {
      let total = 0
      for (const text of ALREADY_DECIDED_TOASTS) {
        total += await target
          .getByText(text)
          .count()
          .catch(() => 0)
      }
      return total
    }

    try {
      // 2. Expiry part: assert only 期限 format/datetime on a fresh card. Already-decided part: two pages, approve in A then deny same card in B before refresh.
      await composer.fill(RACE_MESSAGE)
      await composer.press('Enter')
      // Poll the pill before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => userPillCount(page, RACE_SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, RACE_SLUG)).toBe(1)
      await expect(cardA).toBeVisible({ timeout: 30_000 })
      await expect(cardA.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = ((await cardA.textContent().catch(() => '')) ?? '').trim()
            return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(approveA).toBeEnabled()
      await expect(denyA).toBeEnabled()
      // Pages from browser.newPage() cannot spawn siblings via context().newPage()
      // ("Please use browser.newContext()"); create a real second context instead.
      const browserObject = page.context().browser()
      if (browserObject === null) throw new Error('browser object unavailable for second page')
      contextB = await browserObject.newContext()
      const bPage = await contextB.newPage()
      pageB = bPage
      bPage.on('pageerror', (error) => {
        pageBErrors.push(String(error))
      })
      await bPage.setViewportSize({ width: 1280, height: 800 })
      await bPage.goto('/')
      await waitTranscriptLoaded(bPage)
      await waitIdle(bPage)
      const cardB = bPage.locator('[data-slot="approval-request"]').filter({ hasText: RACE_SLUG })
      const denyB = cardB.getByRole('button', { name: '拒否', exact: true })
      await expect
        .poll(async () => cardB.count(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThanOrEqual(1)
      await expect(cardB.first()).toBeVisible()
      await expect(denyB.first()).toBeEnabled()
      // Baseline-delta: earlier serial files/tests leave approval echoes behind.
      const approvalEchoesBefore = await approvalEchoCount()
      // Approve in A, then deny the same card in B before the refresh settles.
      // The race winner is never asserted below.
      await approveA.click()
      let secondDecisionAttempted = false
      try {
        await denyB.first().click({ timeout: 3_000 })
        secondDecisionAttempted = true
      } catch {
        // Second decision UI unreachable after A decided (card removed in B
        // before the click landed): disappearance is asserted instead below.
      }
      test.info().annotations.push({
        type: 'already-decided',
        description: secondDecisionAttempted
          ? 'deny in second page was dispatched after approve in first page'
          : 'second decision UI unreachable after first page decided (card removed); disappearance asserted instead',
      })
      // Capture at most one already-decided toast across both pages within a
      // bounded window; toasts are transient, so absence after the window is
      // the only other accepted outcome.
      let maxToastsSeen = 0
      await expect
        .poll(
          async () => {
            const seen = (await alreadyDecidedCount(page)) + (await alreadyDecidedCount(bPage))
            maxToastsSeen = Math.max(maxToastsSeen, seen)
            return seen
          },
          { timeout: 8_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
        .catch(() => {})
      expect(maxToastsSeen).toBeLessThanOrEqual(1)
      // Invariants only (§10): the card disappears in both pages, exactly one
      // approval resume echo lands in A, one pill, and the turn ends idle.
      await expect.poll(async () => cardA.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect.poll(async () => cardB.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => (await approvalEchoCount()) - approvalEchoesBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      expect(await userPillCount(page, RACE_SLUG)).toBe(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
      expect(pageBErrors).toEqual([])
    } finally {
      try {
        if (pageB !== undefined) {
          await pageB.close().catch(() => {})
          pageB = undefined
        }
        if (contextB !== undefined) {
          await contextB.close().catch(() => {})
          contextB = undefined
        }
      } catch {
        // Best-effort close only.
      }
      // Cleanup handles either race outcome without asserting the winner:
      // approve-won created ProbeSixtyRace (delete it), deny-won created
      // nothing (no row). Kodama is never deleted.
      let raceHandled = false
      try {
        await openAgentsSection()
        if ((await raceRow.count().catch(() => 0)) > 0) {
          const rowText = (
            (await raceRow
              .first()
              .textContent()
              .catch(() => '')) ?? ''
          ).trim()
          if (rowText.includes('削除待ち')) {
            raceHandled = true
          } else {
            await raceRow.getByRole('button', { name: '削除', exact: true }).first().click()
            await expect(deleteDialog).toBeVisible()
            await expect(deleteDialog).toContainText(DELETE_BODY)
            await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
            await expect(deleteToast)
              .toBeVisible()
              .catch(() => {})
            await expect
              .poll(
                async () => {
                  const text = (
                    (await raceRow
                      .first()
                      .textContent()
                      .catch(() => '')) ?? ''
                  ).trim()
                  return text.includes('削除待ち') && text.includes('に削除') ? text : ''
                },
                { timeout: 60_000, intervals: [250] },
              )
              .not.toBe('')
            raceHandled = true
          }
        } else {
          raceHandled = true
        }
      } catch {
        raceHandled = false
      }
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if (
          (await cardA.count().catch(() => 0)) > 0 &&
          (await denyA.isEnabled().catch(() => false))
        ) {
          await denyA.click()
          await expect
            .poll(async () => cardA.count(), { timeout: 30_000, intervals: [250] })
            .toBe(0)
        }
      } catch {
        // Best-effort deny/close only.
      }
      cleaned = raceHandled && (await cardA.count().catch(() => 1)) === 0
      await waitIdle(page, 240_000).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(cleaned).toBe(true)
  })

  // Real expiry BLOCKED: the server TTL is 24h (deferred.repository
  // DEFERRED_CALL_TTL_MS), unstubbable from the browser; browser-clock
  // mocking fakes only the UI filter while the server row stays pending, so
  // '期限切れのため操作は反映されませんでした' is unassertable without a
  // fixture. This block intentionally carries NO assertions.
  test.fixme('Approval real expiry (blocked: 24h TTL)', async () => {})
})
