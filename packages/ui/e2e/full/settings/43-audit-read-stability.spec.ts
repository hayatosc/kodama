/**
 * Audit log (§8.4): the 監査ログ region (located by role+name) shows columns
 * 日時/操作/対象/変更元/内容 with the seeded raw action codes agent.create,
 * agent.activate, system.seed and credential.put present among the data rows.
 * Presence is asserted, never exact order or count, because serial full runs
 * append auditable actions from other files ahead of the seed rows. Reading
 * audit never appends events: navigating to 使用量 and back to 監査 with no
 * intervening auditable action recounts the identical count and first-row
 * action. The credential.put row is the documented D8 caveat — only the
 * provider substring (openai) in target/content and the fingerprint-suffix
 * shape (…8 hex chars) are asserted, never a resolved-name shape and never a
 * full secret: the seeded fake key string must not appear anywhere in the
 * region while settings is open (§10.7, metadata only). Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const COLUMN_HEADERS = ['日時', '操作', '対象', '変更元', '内容']
const SEEDED_ACTIONS = ['agent.create', 'agent.activate', 'system.seed', 'credential.put']
const SEEDED_SECRET = 'sk-fake-e2e-key-0123456789'
// The audit endpoint's default page size; fewer loaded rows than this means every row is shown.
const AUDIT_PAGE_SIZE = 50

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Audit: seeded rows shape and read-stability', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    // The audit table region is located by role+name only — never bare getByText (§9.3).
    const auditRegion = settingsDialog.getByRole('region', { name: '監査ログ' })
    const dataRows = auditRegion.locator('tbody tr')
    const loadMoreButton = settingsDialog.getByRole('button', {
      name: 'さらに読み込む',
      exact: true,
    })

    const readRows = async (): Promise<string[][]> => {
      const count = await dataRows.count()
      const rows: string[][] = []
      for (let index = 0; index < count; index += 1) {
        rows.push(
          (await dataRows.nth(index).locator('td').allTextContents()).map((text) => text.trim()),
        )
      }
      return rows
    }
    const waitRowsLoaded = async (): Promise<void> => {
      await expect
        .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
    }

    try {
      // 1. Fresh seeded stack. Open 設定 → 監査, region 監査ログ. Count data rows.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '監査', exact: true }).click()
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const headers = (await auditRegion.getByRole('columnheader').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(headers).toEqual(COLUMN_HEADERS)
      const firstRows = await readRows()
      const firstCount = firstRows.length
      const firstAction = firstRows[0]?.[1] ?? ''
      expect(firstCount).toBeGreaterThan(0)
      expect(firstAction).not.toBe('')

      // 2. Navigate to another settings section and back to 監査 (or close/reopen settings to audit), recount rows and compare first-row action codes.
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(settingsDialog.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await settingsNav.getByRole('button', { name: '監査', exact: true }).click()
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const secondRows = await readRows()
      // No auditable action happened between the reads: count and leading row are identical —
      // merely reading audit never appends audit events (§8.4 read-stability).
      expect(secondRows.length).toBe(firstCount)
      expect(secondRows[0]?.[1] ?? '').toBe(firstAction)

      // Seeded raw action codes are present among the rows. Presence only, never exact order or
      // count: serial full runs append auditable actions from other files ahead of the seed rows,
      // so page forward only if a seeded code is not on the first page yet.
      let rows = secondRows
      const missingSeeded = (): string[] =>
        SEEDED_ACTIONS.filter((code) => !rows.some((row) => row[1] === code))
      for (let pageTurn = 0; missingSeeded().length > 0 && pageTurn < 10; pageTurn += 1) {
        if (!(await loadMoreButton.isVisible().catch(() => false))) break
        const beforeCount = rows.length
        await loadMoreButton.click()
        await expect
          .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThan(beforeCount)
        rows = await readRows()
      }
      expect(missingSeeded()).toEqual([])
      // Origins shown are only 手動 (operator) or システム (system) (§8.4).
      for (const origin of new Set(rows.map((row) => row[3] ?? ''))) {
        expect(['手動', 'システム']).toContain(origin)
      }

      // Credential row (D8 caveat): assert the provider substring and the fingerprint-suffix
      // shape only — never a resolved-name shape for the target, and never any full secret.
      const credentialRow = rows.find((row) => row[1] === 'credential.put')
      expect(credentialRow).toBeDefined()
      const credentialTarget = credentialRow?.[2] ?? ''
      const credentialContent = credentialRow?.[4] ?? ''
      expect(credentialTarget).toContain('openai')
      expect(credentialContent).toContain('openai')
      expect(credentialContent).toMatch(/…[0-9a-f]{8}/i)
      expect(credentialContent).not.toContain(SEEDED_SECRET)
      // The seeded fake key itself never appears anywhere in the region while settings is open.
      const regionText = (await auditRegion.textContent()) ?? ''
      expect(regionText).not.toContain(SEEDED_SECRET)
      expect(regionText).not.toContain('sk-fake')
      // Pagination guard: with fewer than one full page loaded every row is already shown, so
      // さらに読み込む must not appear (§8.4).
      if (rows.length < AUDIT_PAGE_SIZE) {
        await expect(loadMoreButton).toHaveCount(0)
      }

      // Close settings with Escape at the end.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      // 3. Check failure conditions: merely opening/reopening 監査 appending rows, pagination
      // appearing when all rows are already shown, or full secret material in 内容 (§10.7) —
      // covered by the assertions above.
    } finally {
      // Close the settings dialog (Escape) if it is still open so later serial tests start clean.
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
