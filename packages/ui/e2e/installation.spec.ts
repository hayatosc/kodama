/**
 * Browser end-to-end: a fresh installation in a real Chromium — register a provider credential
 * through the settings screen, create the first agent, send a chat message and see the answer,
 * pause/resume from settings, and (against the fake provider) queue follow-ups, stop a run, and
 * fail a turn with a queued follow-up behind it. With `KODAMA_E2E_OPENAI_KEY` set the chat uses
 * the real OpenAI API; otherwise the local fake provider answers.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  createFirstAgent,
  fakeControl,
  fakeState,
  gotoEmptyState,
  registerCredential,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from './boot.ts'

const FAKE_KEY = 'sk-fake-e2e-key-0123456789'
/** A real OpenAI API key from the environment (`op read`); absent means the fake provider. */
const REAL_KEY = process.env.KODAMA_E2E_OPENAI_KEY
const MESSAGE = 'こんにちは、ブラウザE2Eテストです'

test.describe.serial('installationから最初のメッセージまで', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await gotoEmptyState(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('設定画面から認証情報を登録する', async () => {
    await registerCredential(page, REAL_KEY ?? FAKE_KEY)
  })

  test('最初のエージェントを作成して会話画面を開く', async () => {
    await createFirstAgent(page)
  })

  test('送信したメッセージが履歴に残り、応答がUIに表示される', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    await composer.fill(MESSAGE)
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText(MESSAGE)).toBeVisible()
    await waitIdle(page)
    await expect(page.getByText(/OpenAI API error/)).toHaveCount(0)
    await expect(
      page.getByText(/応答できませんでした|モデルの呼び出しでエラーが発生しました/),
    ).toHaveCount(0)
    if (!REAL_KEY) {
      await expect(
        page.getByText(/fake-answer\[こんにちは、ブラウザE2Eテストです\]/).first(),
      ).toBeVisible()
    }
    await expect(composer).toHaveValue('')
  })

  test('設定からエージェントを一時停止すると送信できなくなる', async () => {
    await page.getByRole('button', { name: '設定' }).first().click()
    await page.getByRole('button', { name: '一時停止', exact: true }).first().click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('を一時停止しますか？')
    await dialog.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect(page.getByText(/を一時停止しました/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
  })

  test('設定から再開すると再び送信できる', async () => {
    await page.getByRole('button', { name: '設定' }).first().click()
    await page.getByRole('button', { name: '再開', exact: true }).first().click()
    await expect(page.getByText(/を再開しました/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByLabel(/にメッセージ/)).toBeEnabled()
  })

  test('リロードしても会話とエージェントの状態が残る', async () => {
    await page.reload()
    await waitTranscriptLoaded(page)
    await expect(page.getByLabel(/にメッセージ/)).toBeEnabled()
    expect(await userPillCount(page, MESSAGE)).toBe(1)
    if (!REAL_KEY) {
      await expect(
        page.getByText(/fake-answer\[こんにちは、ブラウザE2Eテストです\]/).first(),
      ).toBeVisible()
    }
  })

  test('実行中にキューしたメッセージはターンの後に一度だけ届く', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    await fakeControl({ reset: true, delayMs: 2_500 })
    const composer = page.getByLabel(/にメッセージ/)
    await composer.fill('キュー前のメッセージ')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('キュー前のメッセージ')).toBeVisible()
    await composer.fill('キューしたメッセージ')
    await composer.press('Tab')
    await expect(page.getByText('キューしたメッセージ')).toBeVisible()
    await fakeControl({ delayMs: 0 })
    await waitIdle(page)
    expect(await userPillCount(page, 'キューしたメッセージ')).toBe(1)
    expect(await userPillCount(page, 'キュー前のメッセージ')).toBe(1)
    const calls = (await fakeState()).calls
    const beforeIndex = calls.findIndex(
      (c) => c.status === 'completed' && c.lastUserText.includes('キュー前のメッセージ'),
    )
    const queuedIndex = calls.findIndex(
      (c) => c.status === 'completed' && c.lastUserText.includes('キューしたメッセージ'),
    )
    expect(beforeIndex).toBeGreaterThanOrEqual(0)
    expect(queuedIndex).toBeGreaterThan(beforeIndex)
    await expect(page.getByText(/fake-answer\[キューしたメッセージ\]/).first()).toBeVisible()
  })

  test('失敗したターンの後ろのキューは次に実行される', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    await fakeControl({ reset: true, delayMs: 1_500, failNext401: 1 })
    const composer = page.getByLabel(/にメッセージ/)
    await composer.fill('失敗するメッセージ')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('失敗するメッセージ')).toBeVisible()
    await composer.fill('失敗の後ろのメッセージ')
    await composer.press('Tab')
    await fakeControl({ delayMs: 0 })
    await expect(page.getByText(/OpenAI API error/)).toBeVisible({ timeout: 30_000 })
    await waitIdle(page)
    await expect
      .poll(async () => userPillCount(page, '失敗の後ろのメッセージ'), {
        timeout: 15_000,
        intervals: [250],
      })
      .toBe(1)
    const calls = (await fakeState()).calls
    const failedIndex = calls.findIndex(
      (c) => c.status === 'failed401' && c.lastUserText.includes('失敗するメッセージ'),
    )
    expect(failedIndex).toBeGreaterThanOrEqual(0)
    const next = calls[failedIndex + 1]
    expect(next?.status).toBe('completed')
    expect(next?.lastUserText).toContain('失敗の後ろのメッセージ')
    await expect(page.getByText(/fake-answer\[失敗の後ろのメッセージ\]/).first()).toBeVisible()
  })

  test('停止すると実行中のターンが止まる', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    await fakeControl({ reset: true, delayMs: 4_000 })
    // The transcript already holds the intentional 401 from the previous test.
    const apiErrorsBefore = await page.getByText(/OpenAI API error/).count()
    const composer = page.getByLabel(/にメッセージ/)
    await composer.fill('止めるメッセージ')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('止めるメッセージ')).toBeVisible()
    await page.getByRole('button', { name: '停止' }).click()
    await fakeControl({ delayMs: 0 })
    await waitIdle(page)
    expect(await userPillCount(page, '止めるメッセージ')).toBe(1)
    expect(await page.getByText(/OpenAI API error/).count()).toBe(apiErrorsBefore)
    const calls = (await fakeState()).calls
    expect(calls.some((c) => c.lastUserText.includes('止めるメッセージ') && c.aborted)).toBe(true)
    expect(
      calls.some((c) => c.status === 'completed' && c.lastUserText.includes('止めるメッセージ')),
    ).toBe(false)
    await expect(page.getByText(/fake-answer\[止めるメッセージ\]/)).toHaveCount(0)
    await expect(composer).toBeEnabled()
  })
})
