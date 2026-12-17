import { expect, test } from '@playwright/test'
import { ensureWorkspace, userPillCount, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

test('Grouped capabilities, confirmation and memory preferences survive reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
  const capabilities = panel.getByRole('tab', { name: 'できること' })
  const memory = panel.getByRole('tab', { name: '記憶' })
  const remember = panel.getByRole('switch', { name: '会話中の記憶の保存' })
  const web = panel.getByRole('switch', { name: 'ウェブ検索・閲覧' })
  const standard = panel.getByRole('radio', { name: '重要な操作のみ確認する' })
  const ask = panel.getByRole('radio', { name: '毎回確認する' })
  // Sending waits for the settings write and the worker's applied version.
  async function persist(marker: string) {
    const before = await userPillCount(page, marker)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
    await composer.fill(marker)
    await composer.press('Enter')
    await expect.poll(() => userPillCount(page, marker)).toBe(before + 1)
    await waitIdle(page)
    await page.reload()
    await waitTranscriptLoaded(page)
    await capabilities.click()
  }
  await capabilities.click()
  for (const name of [
    'ウェブ検索・閲覧',
    'コードの実行',
    'ファイルの作成・管理',
    '他のエージェントとの連携',
    'タスクの予約・定期実行',
    'エージェントの作成',
  ]) {
    await expect(panel.getByRole('switch', { name })).toBeChecked()
  }
  await expect(
    panel.getByText(/current_time|execute_code|memory_search|Run JavaScript/),
  ).toHaveCount(0)
  await expect(standard).toBeChecked()
  await web.uncheck()
  await ask.check()
  await memory.click()
  await remember.uncheck()
  await persist('TOOL28TOKEN')
  await expect(web).not.toBeChecked()
  await expect(ask).toBeChecked()
  await expect(panel.getByRole('button', { name: /標準に戻す/ })).toHaveCount(0)
  await standard.check()
  await expect(panel.getByText(/ファイル削除、他のエージェントへの送信/)).toHaveCount(0)
  await expect(web).not.toBeChecked()
  await web.check()
  await memory.click()
  await expect(remember).not.toBeChecked()
  await remember.check()
  await persist('RESTORE28TOKEN')
  await expect(web).toBeChecked()
  await expect(standard).toBeChecked()
  await memory.click()
  await expect(remember).toBeChecked()
})
