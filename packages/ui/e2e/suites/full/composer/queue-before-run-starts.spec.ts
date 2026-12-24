import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('Tab queues a message typed before the previous send is accepted', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname.endsWith('/sendInput'),
    async (route) => {
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  const composer = page.getByLabel(/にメッセージ/)
  await composer.fill('先に送る発言')
  await composer.press('Enter')
  await composer.fill('続けて送る発言')
  await composer.press('Tab')
  await expect(composer).toHaveValue('')
  await expect(composer).toBeFocused()
  await expect(page.getByRole('group', { name: 'キュー' })).toContainText('続けて送る発言')
  release.resolve()
  await expect(page.getByText(/fake-answer\[続けて送る発言\]/).first()).toBeVisible()
  await waitIdle(page)
  expect(await userPillCount(page, '先に送る発言')).toBe(1)
  expect(await userPillCount(page, '続けて送る発言')).toBe(1)
})
