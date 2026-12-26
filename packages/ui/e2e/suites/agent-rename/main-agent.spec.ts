import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

test('changing the main agent name preserves its address and conversation', async ({ page }) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.setViewportSize({ width: 1280, height: 800 })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })

  const original = 'Kodama'
  const renamed = 'こだまの助手'
  const before = 'RENAME102TOKEN'
  const after = 'RENAME102BTOKEN'
  const transcript = page.locator('[data-slot="transcript"]')
  const sidebar = page.getByRole('navigation', { name: 'エージェント' })
  const main = sidebar.getByRole('link', { name: /^メイン / })
  const address = await main.getAttribute('href')
  expect(address).toBeTruthy()
  const settings = page
    .locator('dialog')
    .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
  const list = settings.getByRole('region', { name: 'エージェント一覧' })
  const composer = (name: string) =>
    page.getByRole('textbox', { name: `${name}にメッセージ`, exact: true })

  async function rename(from: string, to: string): Promise<void> {
    await sidebar.getByRole('button', { name: '設定', exact: true }).click()
    await settings
      .getByRole('navigation', { name: '設定の項目' })
      .getByRole('button', { name: 'エージェント', exact: true })
      .click()
    await expect(list.getByRole('link', { name: 'メモ鳥', exact: true })).toBeVisible()
    await list.getByRole('link', { name: from, exact: true }).click()
    const name = settings.getByRole('textbox', { name: '名前', exact: true })
    const change = settings.getByRole('button', { name: '変更', exact: true })
    await expect(name).toHaveValue(from)
    await expect(settings.getByRole('textbox', { name: 'スラッグ' })).toHaveCount(0)
    await expect(change).toBeDisabled()
    await name.fill(to)
    await change.click()
    await expect(settings.getByText('名前を変更しました', { exact: true }).first()).toBeVisible()
    await expect(name).toHaveValue(to)
    await expect(change).toBeDisabled()
    await settings.getByRole('button', { name: 'エージェントの一覧へ戻る' }).click()
    await expect(list.getByRole('link', { name: to, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  }

  async function expectSelected(name: string): Promise<void> {
    await expect(main).toHaveAttribute('aria-current', 'true')
    await expect(main).toHaveAttribute('href', address ?? '')
    await expect(main).toContainText(name)
    await expect(sidebar.getByRole('heading', { name: 'エージェント', exact: true })).toBeVisible()
    await expect(sidebar.getByRole('heading', { name: 'システム', exact: true })).toHaveCount(0)
    await expect(sidebar.getByRole('link').filter({ hasText: 'メモ鳥' })).toBeVisible()
    await expect(page.getByRole('main', { name: `${name} との会話` })).toBeVisible()
    await expect(composer(name)).toBeEnabled()
  }

  async function expectMessage(token: string): Promise<void> {
    await expect.poll(() => userPillCount(page, token)).toBe(1)
    await expect(
      transcript.locator('[data-role=assistant]').filter({ hasText: `fake-answer[${token}]` }),
    ).toHaveCount(1)
  }

  async function send(name: string, token: string): Promise<void> {
    expect(await userPillCount(page, token)).toBe(0)
    await composer(name).fill(token)
    await composer(name).press('Enter')
    await expectMessage(token)
    await waitIdle(page)
  }

  await expectSelected(original)
  await send(original, before)
  await rename(original, renamed)
  await expectSelected(renamed)
  await send(renamed, after)
  await expectMessage(before)
  await page.reload()
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await expectSelected(renamed)
  await expectMessage(before)
  await expectMessage(after)
  const text = await transcript.innerText()
  expect(text.indexOf(before)).toBeLessThan(text.indexOf(after))
  const activity = page.locator('[data-slot="activity-feed"]:visible')
  const initial = transcript.locator('[data-role=user]').filter({ hasText: before })
  await activity.getByRole('button').filter({ hasText: before }).click()
  await expect(initial).toBeFocused()
  await page.setViewportSize({ width: 375, height: 667 })
  await page.getByRole('button', { name: '詳細', exact: true }).click()
  await activity.getByRole('button').filter({ hasText: before }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(initial).toBeFocused()
  await expect(initial).toBeInViewport()

  const phoneName = 'こだまの調査係'
  await page.getByRole('button', { name: '詳細', exact: true }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: `${renamed} の名前を変更` }).click()
  const input = sheet.getByRole('textbox', { name: 'エージェント名' })
  await expect(input).toBeFocused()
  await input.fill(`  ${phoneName}  `)
  await input.press('Enter')
  await expect(sheet.getByRole('button', { name: `${phoneName} の名前を変更` })).toBeFocused()
  await sheet.getByRole('button', { name: '閉じる' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(composer(phoneName)).toBeEnabled()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expectSelected(phoneName)
  await expectMessage(before)
  await expectMessage(after)
  await rename(phoneName, original)
  await expectSelected(original)
  await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
  expect(errors).toEqual([])
})
