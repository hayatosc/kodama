import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('a failed send is told once, with its reason, until it is sent again', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  const row = page
    .getByRole('region', { name: '送信に失敗したメッセージ' })
    .getByRole('listitem')
    .filter({ hasText: 'FAILS_ONCE' })
  await page.route('**/sendInput', (route) => route.abort(), { times: 2 })
  await composer.fill('FAILS_ONCE')
  await composer.press('Enter')
  await expect(row.getByRole('alert')).not.toBeEmpty()
  const reason = await row.getByRole('alert').innerText()
  await expect(page.getByText('FAILS_ONCE')).toHaveCount(1)
  await expect(page.getByText(reason)).toHaveCount(1)
  await expect(page.getByText('送信に失敗しました')).toHaveCount(1)

  await row.getByRole('button', { name: '再送' }).click()
  await expect(row.getByRole('button', { name: '再送', exact: true })).toBeEnabled()
  await expect(row.getByRole('alert')).toHaveText(reason)
  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(row.getByRole('alert')).toHaveText(reason)

  await row.getByRole('button', { name: '再送' }).click()
  await expect.poll(() => userPillCount(page, 'FAILS_ONCE')).toBe(1)
  await expect(row).toHaveCount(0)
})

test('a send that fails after the chat was left is told by name, and stays in its chat', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const agent = await page.locator('[data-slot="desktop-title"]').innerText()
  await expect(page).toHaveURL(/\/agents\//)
  const chat = page.url()
  const notice = page.locator('[data-slot="toast"]')

  await page.getByRole('button', { name: 'ワークスペースを作成' }).click()
  const dialog = page.getByRole('dialog', { name: 'ワークスペースを作成' })
  await dialog.getByLabel('名前').fill('失敗の確認')
  await dialog.locator('label', { hasText: agent }).locator('input[type="checkbox"]').check()
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(page.getByRole('heading', { name: '失敗の確認', level: 1 })).toBeVisible()
  const room = page.url()
  const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
  const links = page.getByRole('navigation')
  const open = (url: string) =>
    links
      .locator(`a[href="${new URL(url).pathname}"]:visible`)
      .first()
      .click()

  const roomSend = Promise.withResolvers<void>()
  await page.route(
    '**/sendWorkspaceMessage',
    async (route) => {
      await roomSend.promise
      await route.abort()
    },
    { times: 1 },
  )
  await composer.fill('ROOM_FAILS')
  await composer.press('Enter')
  await expect(page.getByText('送信中', { exact: true })).toBeVisible()
  await open(chat)
  await waitTranscriptLoaded(page)
  roomSend.resolve()
  await expect(
    notice.filter({ hasText: '「失敗の確認」でメッセージを送信できませんでした' }),
  ).toBeVisible()

  const chatSend = Promise.withResolvers<void>()
  await page.route(
    '**/sendInput',
    async (route) => {
      await chatSend.promise
      await route.abort()
    },
    { times: 1 },
  )
  await page.getByLabel(/にメッセージ/).fill('CHAT_FAILS')
  await page.getByLabel(/にメッセージ/).press('Enter')
  await expect(page.getByText('送信中', { exact: true })).toBeVisible()
  await open(room)
  await expect(composer).toHaveValue('ROOM_FAILS')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('送信できませんでした。')
  chatSend.resolve()
  await expect(notice.filter({ hasText: `${agent}への送信に失敗しました` })).toBeVisible()

  await composer.press('Enter')
  await expect(composer).toHaveValue('')
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  await open(chat)
  await expect(
    page.getByRole('region', { name: '送信に失敗したメッセージ' }).getByRole('listitem'),
  ).toContainText('CHAT_FAILS')
})
