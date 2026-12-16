/**
 * Markdown code-fence copy button + external link (§5): the fake-provider echo
 * renders a fenced ts block with a 'ts のコードをコピー' copy button and an
 * explicit markdown link. The link is written explicitly
 * ([ext74](https://example.com/md74)) because a bare URL would absorb the fake
 * echo suffix into its autolink (D15). Clicking copy flips the accessible name
 * within ~1.4s to the …コピーしました form when clipboard is permitted; in a
 * denied harness it flips to 'ts のコードをコピーできませんでした' (D14) —
 * either flip is asserted and the observed branch is recorded via annotation,
 * never a silent no-op. The link opens a NEW page (target=_blank, rel contains
 * noreferrer) while the original page stays unchanged. The user pill keeps the
 * payload literal, unparsed (§5). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full)
 * via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const TOKEN = 'MD74TOKEN'
const CODE_LINE = 'const md74code = "MD74CODELINE";'
const PAYLOAD = TOKEN + '\n\n```ts\n' + CODE_LINE + '\n```\n\n[ext74](https://example.com/md74)'

test.describe.serial('§5 Conversation, transcript, markdown and tools', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Markdown code-fence copy button + external-link new tab', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const urlBefore = page.url()
    let popup: Page | undefined

    try {
      // 1. Fresh seeded stack. Send payload: MD74TOKEN + blank line + fenced ts block (unique code line) + explicit link [ext74](https://example.com/md74). Avoid bare URLs (probe: fake echo suffix ]#id absorbed into bare autolink href - D15 fake artifact). Poll waitIdle, inspect assistant bubble in transcript.
      await composer.fill(PAYLOAD)
      await composer.press('Enter')
      // Poll placement first: right after Enter the run has not started, so
      // waitIdle alone can report a false idle before placement (false-idle guard).
      await expect
        .poll(
          async () => transcript.locator('[data-role="user"]').filter({ hasText: TOKEN }).count(),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      // The user pill stays literal, unparsed markdown (§5; scenario 07 parity):
      // the raw payload text is present and no link/code element is parsed from it.
      const pill = transcript.locator('[data-role="user"]').filter({ hasText: TOKEN })
      await expect(pill).toHaveCount(1)
      await expect(pill.locator('a, code, pre')).toHaveCount(0)
      await expect(pill).toContainText('[ext74](https://example.com/md74)')

      // Assistant bubble (fake echo, markdown-parsed): fenced ts block with the
      // language label and its copy button, plus the explicit external link (§5).
      const bubble = transcript.locator('[data-role="assistant"]').filter({ hasText: CODE_LINE })
      await expect(bubble).toHaveCount(1)
      // Language label is carried by the figure's accessible name ('ts ts のコードをコピー'),
      // not by a standalone 'ts' text node — assert the figure name instead.
      await expect(bubble.locator('figure').first()).toBeVisible()
      await expect(bubble.locator('figure').first()).toHaveAccessibleName(/ts/)
      await expect(bubble.locator('code').filter({ hasText: 'MD74CODELINE' }).first()).toBeVisible()
      const copyButton = bubble.getByRole('button', { name: 'ts のコードをコピー', exact: true })
      await expect(copyButton).toBeVisible()
      const extLink = bubble.getByRole('link', { name: 'ext74', exact: true })
      await expect(extLink).toBeVisible()
      await expect(extLink).toHaveAttribute('href', 'https://example.com/md74')
      await expect(extLink).toHaveAttribute('target', '_blank')
      const rel = (await extLink.getAttribute('rel')) ?? ''
      expect(rel).toContain('noreferrer')

      // 2. Attempt clipboard grant, click copy button, poll name flip. Click ext74 capturing popup, close in finally.
      try {
        await page.context().grantPermissions(['clipboard-write', 'clipboard-read'])
      } catch {
        // Grant unavailable in this harness; the denied flip (D14) is asserted below.
      }
      await copyButton.click()
      // The accessible name flips within ~1.4s by prefix: …コピーしました when
      // permitted, or the denied …コピーできませんでした form (D14). Assert a
      // flip either way and record the observed branch — never a silent no-op.
      let branch = ''
      // Stable locator: after the flip the exact-name locator no longer resolves, and
      // the flip may be in visible text rather than aria-label — check both channels.
      const copyButtonStable = bubble.locator('figure').getByRole('button').first()
      await expect
        .poll(
          async () => {
            const ariaLabel =
              (await copyButtonStable.getAttribute('aria-label').catch(() => null)) ?? ''
            const text = (await copyButtonStable.textContent().catch(() => '')) ?? ''
            const label = ariaLabel + ' ' + text
            if (label.includes('コピーできませんでした')) branch = 'denied: ' + label.trim()
            else if (label.includes('コピーしました')) branch = 'copied: ' + label.trim()
            return branch
          },
          { timeout: 10_000, intervals: [100] },
        )
        .not.toBe('')
      test.info().annotations.push({ type: 'clipboard-copy-branch-74', description: branch })

      // External link: register the popup capture BEFORE the click, then close
      // the popup in finally so a failure cannot leave the external tab open.
      try {
        const popupPromise = page.context().waitForEvent('page', { timeout: 30_000 })
        await extLink.click()
        popup = await popupPromise
        await expect
          .poll(() => popup?.url() ?? '', { timeout: 30_000, intervals: [250] })
          .toContain('example.com/md74')
        expect(pageErrors).toEqual([])
      } finally {
        if (popup && !popup.isClosed()) await popup.close().catch(() => {})
      }
      popup = undefined
      // Original page unchanged: same URL, transcript still mounted (§5).
      expect(page.url()).toBe(urlBefore)
      await expect(transcript.locator('[data-role="user"]').filter({ hasText: TOKEN })).toHaveCount(
        1,
      )
      expect(pageErrors).toEqual([])

      // 3. FAILURE if copy button absent/no flip, link same-tab, or target/rel mismatch — covered by the assertions above.
    } finally {
      if (popup && !popup.isClosed()) await popup.close().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
