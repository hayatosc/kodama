import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../support/boot.ts'

const FAKE_KEY = 'sk-fake-e2e-key-0123456789'
const OUT = '/tmp/kodama-review-workspace/shots'
const LOGS = '/tmp/kodama-review-workspace/logs'

async function createAgent(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '新しいエージェントを作成' }).click()
  await page.getByRole('menuitem', { name: 'マニュアルで作成' }).click()
  const dialog = page.getByRole('dialog', { name: '新しいエージェントを作成' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(page.getByRole('link', { name: new RegExp(name) }).first()).toBeVisible({
    timeout: 60_000,
  })
}

async function createWorkspace(
  page: Page,
  name: string,
  members: readonly string[],
  instructions?: string,
): Promise<void> {
  await page.getByRole('button', { name: 'Workspace を作成' }).click()
  const dialog = page.getByRole('dialog', { name: 'Workspace を作成' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('名前').fill(name)
  if (instructions !== undefined) await dialog.getByLabel('指示（任意）').fill(instructions)
  for (const member of members) {
    await dialog.locator('label', { hasText: member }).locator('input[type="checkbox"]').check()
  }
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
}

async function sendMessage(
  page: Page,
  content: string,
  mention?: string,
  reply = false,
): Promise<void> {
  if (mention !== undefined) {
    const chip = page.getByRole('button', { name: mention, exact: true })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  if (reply) await page.getByRole('button', { name: 'このメッセージに返信' }).last().click()
  const composer = page.getByLabel('メッセージ')
  await composer.fill(content)
  await page.getByRole('button', { name: '送信' }).click()
}

test.describe.serial('Workspace acceptance', () => {
  let browser: Browser
  let page: Page
  let phone: Page
  const errors: string[] = []
  const workspaceName = '研究メンバー'
  const secondWorkspaceName = '別室'

  function watch(page: Page, label: string): void {
    page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`)
    })
  }

  test.beforeAll(async ({ browser: launched }) => {
    test.setTimeout(600_000)
    browser = launched
    mkdirSync(OUT, { recursive: true })
    mkdirSync(LOGS, { recursive: true })
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    watch(page, 'desktop')
    await ensureWorkspace(page, FAKE_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await expect(page.getByRole('link', { name: /メモ鳥/ }).first()).toBeVisible()
    await page.screenshot({ path: `${OUT}/initial-desktop.png`, fullPage: false })
    phone = await browser.newPage({ viewport: { width: 390, height: 844 } })
    watch(phone, 'phone')
    await phone.goto('/')
    await expect(phone.getByText('Kodama').first()).toBeVisible({ timeout: 120_000 })
    await phone.screenshot({ path: `${OUT}/initial-phone.png`, fullPage: false })
  })

  test.afterAll(async () => {
    await page.close()
    await phone.close()
    await browser.close()
    writeFileSync(`${LOGS}/workspace-e2e.log`, errors.join('\n'))
  })

  test('creates workspace members and a Japanese multi-member conversation', async () => {
    test.setTimeout(300_000)
    await createAgent(page, 'research')
    await createAgent(page, 'reviewer')
    await createWorkspace(page, workspaceName, ['research', 'reviewer'], '根拠を添えて簡潔に返す。')
    await sendMessage(page, 'この計画の弱点を挙げてください。', 'research')
    await expect(page.getByText(/調査担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)
    await sendMessage(page, 'では評価指標を具体的にしてください。', undefined, true)
    await expect
      .poll(async () => (await page.getByText(/調査担当です。/).count()) >= 2, { timeout: 60_000 })
      .toBe(true)
    await waitIdle(page)
    await sendMessage(page, 'レビュー観点も追加してください。', 'reviewer')
    await expect(page.getByText(/レビュー担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)
    await expect(page.getByText('研究メンバー', { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: `${OUT}/practical-desktop.png`, fullPage: false })
  })

  test('reloads history and keeps rooms isolated while streaming and reconnecting', async () => {
    test.setTimeout(300_000)
    await page.reload()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/調査担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/レビュー担当です。/).first()).toBeVisible({ timeout: 60_000 })

    await createWorkspace(page, secondWorkspaceName, ['reviewer'])
    await fakeControl({ reset: true, chunkDelayMs: 1500 })
    try {
      await page
        .getByRole('link', { name: new RegExp(workspaceName) })
        .first()
        .click()
      await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible()
      await sendMessage(page, '[e2e:stream] WSROOM1 途中経過', 'research')
      await expect(page.getByText(/fake-stream\[WSROOM1\]/).first()).toBeVisible({
        timeout: 60_000,
      })
      await page
        .getByRole('link', { name: new RegExp(secondWorkspaceName) })
        .first()
        .click()
      await expect(page.getByRole('heading', { name: secondWorkspaceName, level: 1 })).toBeVisible()
      await expect(page.getByText(/fake-stream\[WSROOM1\]/)).toHaveCount(0)
      await page
        .getByRole('link', { name: new RegExp(workspaceName) })
        .first()
        .click()
      await expect(page.getByText(/chunk-two/).first()).toBeVisible({ timeout: 60_000 })

      await fakeControl({ chunkDelayMs: 1200 })
      await sendMessage(page, '[e2e:stream] WSRECONNECT 再読込', 'reviewer')
      await expect(page.getByText(/fake-stream\[WSRECONNECT\]/).first()).toBeVisible({
        timeout: 60_000,
      })
      await page.reload()
      await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      await expect(page.getByText(/chunk-two/).first()).toBeVisible({ timeout: 60_000 })
      await expect(page.getByText(/fake-stream\[WSRECONNECT\]/).first()).toBeVisible({
        timeout: 60_000,
      })
      await waitIdle(page)
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('archives and restores the room without touching the DM', async () => {
    test.setTimeout(300_000)
    await page
      .getByRole('link', { name: /Kodama/ })
      .first()
      .click()
    await expect(page.getByText(/はじめまして、Kodamaです。/)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/この計画の弱点/)).toHaveCount(0)
    await expect(page.getByText(/WSROOM1/)).toHaveCount(0)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible()
    await page.getByRole('button', { name: 'Workspace をアーカイブ' }).click()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/調査担当です。/).first()).toBeVisible()
    await page.reload()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('button', { name: 'Workspace を復元' }).click()
    await expect(page.getByLabel('メッセージ')).toBeVisible({ timeout: 60_000 })
    await sendMessage(page, '再開後の確認です。', 'research')
    await expect(page.getByText(/再開後の確認です/).first()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)
  })

  test('phone layout supports list, detail drawer and conversation', async () => {
    test.setTimeout(300_000)
    await phone.goto('/')
    await expect(phone.getByRole('link', { name: /メモ鳥/ }).first()).toBeVisible({
      timeout: 120_000,
    })
    await phone
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(phone.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await expect(phone.getByText(/調査担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await phone.screenshot({ path: `${OUT}/practical-phone.png`, fullPage: false })
    await phone.getByRole('button', { name: '一覧に戻る' }).click()
    await expect(phone.getByRole('heading', { name: 'Workspace' })).toBeVisible()
    await phone
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await phone.getByRole('button', { name: 'メンバーと詳細' }).click()
    await expect(phone.getByRole('dialog', { name: 'メンバーと詳細' })).toBeVisible()
    await expect(phone.getByText('reviewer', { exact: true }).first()).toBeVisible()
    await phone.getByRole('button', { name: '閉じる' }).click()
    await sendMessage(phone, 'スマホからの確認です。', 'research')
    await expect
      .poll(async () => (await phone.getByText(/スマホからの確認です/).count()) >= 1, {
        timeout: 60_000,
      })
      .toBe(true)
    await waitIdle(phone)
  })
})
