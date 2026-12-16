/**
 * Clipboard-real paste branch audit for scenario 14 (§6/§10.4, existing-delta): reuses
 * scenario 14's exact payload (Japanese text, a surrogate-pair emoji, a ZWJ emoji
 * sequence and the PASTE14TOKEN marker) and its assertions, but audits WHICH insert
 * branch actually ran. Branch (a) is attempted FIRST — grant clipboard-read/write,
 * navigator.clipboard.writeText, then Control+V — and only a throw/denial falls back
 * to branch (b) keyboard.insertText. The executed branch plus the outcome
 * classification is recorded via test.info().annotations (type clipboard-branch);
 * a silent fallback without that annotation is a failure. Generator-probed in the
 * MCP harness: writeText threw NotAllowedError (Write permission denied), so the
 * fallback fired there; under the full-suite config a branch-(a) success upgrades
 * scenario 14 to real-paste-verified, while a renewed denial keeps 14
 * fallback-verified and leaves scenario 74 copy-success technique-dependent (D14).
 * Pill/echo/fakeState counts are baseline-delta because the reused payload token
 * may already exist on a shared serial stack from scenario 14 itself. Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN = 'PASTE14TOKEN'
// 😀 is a surrogate pair; 👨‍👩‍👧‍👦 joins four emoji with ZWJ (U+200D); 🎉 is another pair.
const PAYLOAD =
  TOKEN +
  ' こんにちは世界 \u{1F600} ' +
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} \u{1F389} 日本語テスト'

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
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

  test('Clipboard-real paste branch audit for scenario 14', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const echoLocator = transcript.getByText('fake-answer[' + PAYLOAD + ']', { exact: false })

    try {
      // 1. Fresh seeded stack. Scenario 14 payload twice-recorded: (a) real clipboard grantPermissions clipboard-read/write + navigator.clipboard.writeText + Control+V; (b) keyboard.insertText fallback. Annotate executed branch via test.info().annotations. Round-1 implemented header records: MCP harness denied writes (NotAllowedError), fallback fired.
      const callsBefore = (await fakeState()).calls.length
      // Baseline-delta counts: the reused scenario-14 token may already be on a
      // shared serial stack, so assertions compare against these baselines.
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = await echoLocator.count().catch(() => 0)
      let branchDescription = ''
      let pasted = false
      try {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await composer.click()
        await page.evaluate((text: string) => navigator.clipboard.writeText(text), PAYLOAD)
        await page.keyboard.press('Control+V')
        await expect
          .poll(async () => composer.inputValue(), { timeout: 3_000, intervals: [250] })
          .toBe(PAYLOAD)
        pasted = true
      } catch (error) {
        pasted = false
        const reason = error instanceof Error ? error.name + ': ' + error.message : String(error)
        branchDescription =
          'branch-b keyboard.insertText fallback; branch-a denied (' +
          reason.slice(0, 200) +
          '); classification: fallback-verified (scenario 14 stays fallback-verified; 74 copy-success stays technique-dependent, D14)'
      }
      if (!pasted) {
        // Fallback technique: keyboard.insertText (clipboard paste unavailable here).
        await composer.fill('')
        await composer.click()
        await page.keyboard.insertText(PAYLOAD)
      }
      await expect(composer).toHaveValue(PAYLOAD)
      if (pasted) {
        branchDescription =
          'branch-a real clipboard paste (grantPermissions + navigator.clipboard.writeText + Control+V); classification: real-paste-verified (scenario 14 upgraded)'
      }

      // 2. Record outcome classification. The annotation is mandatory: whichever
      // branch executed, it is recorded here — a silent fallback is a failure.
      test.info().annotations.push({ type: 'clipboard-branch', description: branchDescription })

      // Either branch: textarea == payload exactly (asserted above, surrogate/ZWJ
      // intact); send with Enter, poll pill placement before waitIdle (false-idle
      // guard), then pill exact text, transcript echo and fakeState delta.
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(pillsBefore + 1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      const pills = page.locator('[data-role="user"]').filter({ hasText: TOKEN })
      await expect(pills).toHaveCount(pillsBefore + 1)
      expect(await pills.nth(pillsBefore).textContent()).toBe('あなた:' + PAYLOAD)
      await expect
        .poll(async () => echoLocator.count(), { timeout: 30_000, intervals: [250] })
        .toBe(echoesBefore + 1)
      await expect(composer).toHaveValue('')
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const payloadCalls = newCalls.filter((c) => c.lastUserText === PAYLOAD)
      expect(payloadCalls).toHaveLength(1)
      expect(payloadCalls[0]?.status).toBe('completed')

      // FAILURE if neither branch exact or branch unrecorded/denial sold as real
      // paste — covered by the exact-value poll, the mandatory annotation and the
      // delta assertions above (§6/§10.4; scenario 14 assertions unchanged).
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
