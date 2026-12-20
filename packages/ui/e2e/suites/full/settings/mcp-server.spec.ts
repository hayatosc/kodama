import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

test('MCP settings allow editing and deleting a server even when discovery fails', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('設定').click()
  await page
    .getByRole('navigation', { name: '設定の項目' })
    .getByRole('button', { name: 'MCP', exact: true })
    .click()
  await button('MCP サーバーを接続').first().click()
  await page.locator('input[name=mcpName]').fill('Unconnected fixture')
  await page.locator('input[name=mcpEndpoint]').fill('https://kodama-mcp.example.com/mcp')
  await button('次へ（接続方法を確認）').click()
  await expect(page.getByText('Unconnected fixture に接続', { exact: true })).toBeVisible()
  const failure = 'OAuth 接続を開始できませんでした'
  const notice = page.getByRole('alert').filter({ hasText: failure })
  await expect(notice).toContainText('メタデータを取得できませんでした')
  await page.keyboard.press('Escape')
  await expect(notice).toBeHidden()
  await expect(page.getByRole('region', { name: '通知' }).getByText(failure)).toHaveCount(0)
  const row = page.getByRole('row').filter({ hasText: 'Unconnected fixture' })
  await row.getByRole('button', { name: '編集' }).click()
  const name = page.locator('input[name=editName]')
  await expect(name).toHaveValue('Unconnected fixture')
  await name.fill('Renamed fixture')
  await button('保存').click()
  await expect(page.getByRole('heading', { name: 'Renamed fixture', exact: true })).toBeVisible()
  await page.locator('input[name=editEndpoint]').fill('https://kodama-mcp.example.com/moved')
  await button('保存').click()
  const confirmation = page.getByRole('alertdialog')
  await confirmation.getByRole('button', { name: '接続先を変更' }).click()
  await expect(
    page.getByText('https://kodama-mcp.example.com/moved', { exact: true }),
  ).toBeVisible()
  await button('サーバーを削除').click()
  await confirmation.getByRole('button', { name: 'キャンセル' }).click()
  await expect(name).toHaveValue('Renamed fixture')
  await button('サーバーを削除').click()
  await confirmation.getByRole('button', { name: '削除する' }).click()
  await expect(
    page.getByRole('heading', { name: 'MCP サーバー', exact: true }).first(),
  ).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Renamed fixture' })).toHaveCount(0)
  await expect(page.getByText('MCP サーバーを削除しました', { exact: true })).toBeVisible()
})
