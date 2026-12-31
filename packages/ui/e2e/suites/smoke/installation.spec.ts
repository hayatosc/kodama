import { expect, test, type Page } from '@playwright/test'
import {
  createFirstAgent,
  fakeControl,
  fakeState,
  gotoEmptyState,
  registerCredential,
  readableAgentId,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const FAKE_KEY = 'sk-fake-e2e-key-0123456789'
const REAL_KEY = process.env.KODAMA_E2E_OPENAI_KEY
const MESSAGE = 'こんにちは、ブラウザE2Eテストです'

async function waitForQueueHint(page: Page): Promise<void> {
  await expect(
    page.locator('[aria-label="送信前のメッセージ"]').getByText(/でキューに追加/),
  ).toBeVisible()
}

async function waitForStartedCall(message: string): Promise<void> {
  await expect
    .poll(
      async () =>
        (await fakeState()).calls.some(
          (call) => call.lastUserText.includes(message) && call.status === 'started',
        ),
      { timeout: 30_000, intervals: [100] },
    )
    .toBe(true)
}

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

  test('本文用のフォントを読み込む', async () => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.fonts].some(
            (font) => font.family.includes('Gen Interface JP') && font.status === 'loaded',
          ),
        ),
      )
      .toBe(true)
  })

  test('設定画面から認証情報を登録する', async () => {
    await registerCredential(page, REAL_KEY ?? FAKE_KEY)
  })

  test('最初のエージェントを作成して会話画面を開く', async () => {
    await createFirstAgent(page)
    const greeting = page.getByRole('region', { name: '会話履歴' }).getByText(/Kodamaです。/)
    await expect(greeting).toBeVisible()
    await page
      .getByRole('link', { name: /メモ鳥/ })
      .first()
      .click()
    await expect(page.getByText('記憶を整理すると、ここに結果が表示されます。')).toBeVisible()
    await page.goBack()
    await expect(greeting).toBeVisible()
    await page.reload()
    await waitTranscriptLoaded(page)
    await expect(greeting).toHaveCount(1)
  })

  test('送信したメッセージが履歴に残り、応答がUIに表示される', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    await composer.fill(MESSAGE)
    await page.getByRole('button', { name: '送信' }).click()
    await expect(
      page
        .getByRole('region', { name: '会話履歴' })
        .locator('[data-role="user"]')
        .getByText(MESSAGE),
    ).toBeVisible()
    await waitIdle(page)
    await expect(page.getByText(/OpenAI API error/)).toHaveCount(0)
    await expect(page.getByText(/応答できませんでした|返答の途中で止まりました/)).toHaveCount(0)
    if (!REAL_KEY) {
      await expect(
        page.getByText(/fake-answer\[こんにちは、ブラウザE2Eテストです\]/).first(),
      ).toBeVisible()
    } else {
      await expect
        .poll(
          async () =>
            (await page.locator('[data-role="assistant"]').allTextContents()).some(
              (text) => text.trim().length > 0,
            ),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(true)
    }
    await expect(composer).toHaveValue('')
  })

  test('実行記録から本文を含めずに回答の完了を確認できる', async () => {
    const path = `/api/diagnostics?agent=${await readableAgentId(page, 'Kodama')}`
    const response = await page.request.get(path)
    expect(response.ok()).toBe(true)
    expect(response.headers()['cache-control']).toContain('no-store')
    const report: unknown = await response.json()
    expect(report).toMatchObject({
      submissions: [{ status: 'done', answerEntryId: expect.any(Number), failureSeqs: [] }],
      events: expect.arrayContaining([expect.objectContaining({ message: 'chat.model.finished' })]),
    })
    expect(JSON.stringify(report)).not.toContain(MESSAGE)
    expect((await page.request.get(`${path}&submission=-1`)).status()).toBe(400)
    expect((await page.request.get('/api/diagnostics?agent=absent')).status()).toBe(404)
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
    await page
      .getByRole('dialog', { name: '設定' })
      .getByRole('button', { name: '再開', exact: true })
      .first()
      .click()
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
    await fakeControl({ reset: true, hold: true })
    try {
      const composer = page.getByLabel(/にメッセージ/)
      await composer.fill('キュー前のメッセージ')
      await page.getByRole('button', { name: '送信' }).click()
      await expect(
        page.locator('[data-slot="transcript"]').getByText('キュー前のメッセージ'),
      ).toBeVisible()
      await waitForStartedCall('キュー前のメッセージ')
      await composer.fill('キューしたメッセージ')
      await waitForQueueHint(page)
      await composer.press('Tab')
      const queueGroup = page.locator('[aria-label="送信前のメッセージ"]')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText('キューしたメッセージ')
      await fakeControl({ hold: false })
      await expect
        .poll(async () => userPillCount(page, 'キューしたメッセージ'), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, 'キューしたメッセージ')).toBe(1)
      expect(await userPillCount(page, 'キュー前のメッセージ')).toBe(1)
      const calls = (await fakeState()).calls
      const beforeCalls = calls.filter((c) => c.lastUserText.includes('キュー前のメッセージ'))
      const queuedCalls = calls.filter((c) => c.lastUserText.includes('キューしたメッセージ'))
      expect(beforeCalls).toHaveLength(1)
      expect(beforeCalls[0]?.status).toBe('completed')
      expect(queuedCalls).toHaveLength(1)
      expect(queuedCalls[0]?.status).toBe('completed')
      expect(beforeCalls[0]?.endedAt ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(
        queuedCalls[0]?.startedAt ?? Number.MIN_SAFE_INTEGER,
      )
      await expect(page.getByText(/fake-answer\[キューしたメッセージ\]/).first()).toBeVisible()
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('失敗したターンの後ろのキューは次に実行される', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    await fakeControl({ reset: true, hold: true, failNext401: 1 })
    try {
      const composer = page.getByLabel(/にメッセージ/)
      await composer.fill('失敗するメッセージ')
      await page.getByRole('button', { name: '送信' }).click()
      await expect(
        page.locator('[data-slot="transcript"]').getByText('失敗するメッセージ'),
      ).toBeVisible()
      await waitForStartedCall('失敗するメッセージ')
      await composer.fill('失敗の後ろのメッセージ')
      await waitForQueueHint(page)
      await composer.press('Tab')
      const queueGroup = page.locator('[aria-label="送信前のメッセージ"]')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText('失敗の後ろのメッセージ')
      await fakeControl({ hold: false })
      await expect(page.getByText(/プロバイダーの認証に失敗しました/)).toBeVisible({
        timeout: 30_000,
      })
      await expect(page.getByText(/OpenAI API error|invalid_api_key/)).toHaveCount(0)
      await expect
        .poll(async () => userPillCount(page, '失敗の後ろのメッセージ'), {
          timeout: 15_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      const calls = (await fakeState()).calls
      const failedCalls = calls.filter(
        (c) => c.status === 'failed401' && c.lastUserText.includes('失敗するメッセージ'),
      )
      const nextCalls = calls.filter((c) => c.lastUserText.includes('失敗の後ろのメッセージ'))
      expect(failedCalls).toHaveLength(1)
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]?.status).toBe('completed')
      expect(nextCalls[0]?.id ?? 0).toBeGreaterThan(failedCalls[0]?.id ?? 0)
      await expect(page.getByText(/fake-answer\[失敗の後ろのメッセージ\]/).first()).toBeVisible()
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('停止すると実行中のターンが止まる', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    await fakeControl({ reset: true, hold: true })
    try {
      const apiErrorsBefore = await page.getByText(/プロバイダーの認証に失敗しました/).count()
      const composer = page.getByLabel(/にメッセージ/)
      await composer.fill('止めるメッセージ')
      await page.getByRole('button', { name: '送信' }).click()
      await expect(
        page.locator('[data-slot="transcript"]').getByText('止めるメッセージ'),
      ).toBeVisible()
      await waitForStartedCall('止めるメッセージ')
      await page.getByRole('button', { name: '停止' }).click()
      await expect
        .poll(
          async () =>
            (await fakeState()).calls.some(
              (call) => call.lastUserText.includes('止めるメッセージ') && call.aborted,
            ),
          { timeout: 30_000, intervals: [100] },
        )
        .toBe(true)
      await fakeControl({ hold: false })
      await waitIdle(page)
      expect(await userPillCount(page, '止めるメッセージ')).toBe(1)
      expect(await page.getByText(/プロバイダーの認証に失敗しました/).count()).toBe(apiErrorsBefore)
      const calls = (await fakeState()).calls
      expect(calls.some((c) => c.lastUserText.includes('止めるメッセージ') && c.aborted)).toBe(true)
      expect(
        calls.some((c) => c.status === 'completed' && c.lastUserText.includes('止めるメッセージ')),
      ).toBe(false)
      await expect(page.getByText(/fake-answer\[止めるメッセージ\]/)).toHaveCount(0)
      await expect(composer).toBeEnabled()
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })
})
