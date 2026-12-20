import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

test('replies stay readable while formatting loads and can be formatted after a download fails', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const token = 'MARKDOWN-' + crypto.randomUUID()
  const content = `**${token}** <em>sample</em>`
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
  const reply = page.locator('[data-role="assistant"]').filter({ hasText: token })
  const formatted = reply.locator('strong').filter({ hasText: token })
  await composer.fill(content)
  await composer.press('Enter')
  await expect(formatted).toBeVisible({ timeout: 30_000 })
  await waitIdle(page)

  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname.endsWith('/Streamdown.svelte'),
    async (route) => {
      await release.promise
      await route.abort('failed')
    },
    { times: 1 },
  )
  try {
    await page.reload({ waitUntil: 'commit' })
    await expect(reply).toContainText(content)
    await expect(reply.locator('em')).toHaveCount(0)
    await expect(composer).toBeEditable()
  } finally {
    release.resolve()
  }
  await page.getByRole('button', { name: '書式を再読み込み' }).click()
  await expect(formatted).toBeVisible()
  await expect(reply.locator('em')).toHaveText('sample')
  await expect(reply).toHaveCount(1)
})
