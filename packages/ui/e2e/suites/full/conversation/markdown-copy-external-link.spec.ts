import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
      await composer.fill(PAYLOAD)
      await composer.press('Enter')
      await expect
        .poll(
          async () => transcript.locator('[data-role="user"]').filter({ hasText: TOKEN }).count(),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      const pill = transcript.locator('[data-role="user"]').filter({ hasText: TOKEN })
      await expect(pill).toHaveCount(1)
      await expect(pill.locator('a, code, pre')).toHaveCount(0)
      await expect(pill).toContainText('[ext74](https://example.com/md74)')

      const bubble = transcript.locator('[data-role="assistant"]').filter({ hasText: CODE_LINE })
      await expect(bubble).toHaveCount(1)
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

      try {
        await page.context().grantPermissions(['clipboard-write', 'clipboard-read'])
      } catch {}
      await copyButton.click()
      let branch = ''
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
      expect(page.url()).toBe(urlBefore)
      await expect(transcript.locator('[data-role="user"]').filter({ hasText: TOKEN })).toHaveCount(
        1,
      )
      expect(pageErrors).toEqual([])
    } finally {
      if (popup && !popup.isClosed()) await popup.close().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
