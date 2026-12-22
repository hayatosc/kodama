import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('activity follows a saved task across updates and reconnects, with a link to its request', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })

  const title = '説明会の資料を準備'
  const note = '下書き用の内部メモ'
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
  const feed = page.locator('[data-slot="activity-feed"]')
  const task = feed.locator('li[data-source="task"]').filter({ hasText: title })
  const start = `[e2e:task] ${title}\n集計結果を確認中\n${note}`
  const finish = `[e2e:complete-task] ${title}\n配布資料を作成しました\n${note}`

  async function expectTask(summary: string, status: string, message: string) {
    await expect(task).toHaveCount(1, { timeout: 30_000 })
    await expect(task).toContainText(summary, { timeout: 30_000 })
    await expect(task).toContainText(status)
    await waitIdle(page)
    await expect(feed).not.toContainText(note)
    await expect(feed.locator('li[data-source="run"]').filter({ hasText: title })).toHaveCount(0)
    await task.getByRole('button', { name: /会話を表示/ }).click()
    const target = page.locator('[data-role="user"]').filter({ hasText: message })
    await expect(target).toBeFocused()
    await expect(target).not.toHaveCSS('box-shadow', 'none')
    await composer.focus()
    await expect(target).toHaveCSS('box-shadow', 'none')

    const details = page.locator('details[data-slot="tool-call"]').filter({ hasText: title }).last()
    await details.locator('summary').click()
    await expect(details.getByText('結果', { exact: true })).toBeVisible()
    await expect(details.locator('pre')).toContainText(summary)
    await expect(details.locator('pre')).toContainText(status)
    await expect(details).not.toContainText(note)
    await expect(details).not.toContainText(/probe-task|slug|revision|recordId|replayed/u)
    await details.locator('summary').click()
  }

  await composer.fill(start)
  await composer.press('Enter')
  await expectTask('集計結果を確認中', '進行中', start)
  await expect(feed.getByRole('heading', { name: '現在の作業' })).toBeVisible()

  await page.reload()
  await waitTranscriptLoaded(page)
  await expectTask('集計結果を確認中', '進行中', start)

  await composer.fill(finish)
  await composer.press('Enter')
  await expectTask('配布資料を作成しました', '完了', finish)
  await expect(task).not.toContainText('集計結果を確認中')
})
