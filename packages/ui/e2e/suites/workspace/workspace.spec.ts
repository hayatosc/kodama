import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../support/boot.ts'

const FAKE_KEY = 'sk-fake-e2e-key-0123456789'

async function createAgent(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '新しいエージェントを作成' }).click()
  await page
    .locator('[data-slot="dropdown-menu-item"]:visible', { hasText: '名前を付けて作成' })
    .click()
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
  await page.getByRole('button', { name: 'ワークスペースを作成' }).click()
  const dialog = page.getByRole('dialog', { name: 'ワークスペースを作成' })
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
    await page.getByRole('button', { name: '宛先を選択' }).click()
    await page.getByRole('button', { name: mention, exact: true }).click()
    await expect(page.getByRole('button', { name: `宛先を変更: ${mention}` })).toBeVisible()
  }
  if (reply) await page.getByRole('button', { name: 'このメッセージに返信' }).last().click()
  const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
  await composer.fill(content)
  await page.getByRole('button', { name: '送信' }).click()
}

test.describe.serial('Workspace acceptance', () => {
  let browser: Browser
  let desktopContext: BrowserContext | undefined
  let phoneContext: BrowserContext | undefined
  let page: Page
  let phone: Page
  const errors: string[] = []
  const workspaceName = '研究メンバー'
  const secondWorkspaceName = '別室'

  function watch(target: Page, label: string): void {
    target.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`))
    target.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`)
    })
  }

  test.beforeAll(async ({ browser: launched }) => {
    test.setTimeout(600_000)
    browser = launched
    desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    page = await desktopContext.newPage()
    watch(page, 'desktop')
    await ensureWorkspace(page, FAKE_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await expect(page.getByRole('link', { name: /メモ鳥/ }).first()).toBeVisible()
    phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
    phone = await phoneContext.newPage()
    watch(phone, 'phone')
    await phone.goto('/')
    await waitTranscriptLoaded(phone)
    await expect(phone.getByRole('textbox').first()).toBeVisible({ timeout: 120_000 })
  })

  test.afterEach(() => {
    expect(errors).toEqual([])
    errors.length = 0
  })

  test.afterAll(async () => {
    await desktopContext?.close()
    await phoneContext?.close()
  })

  test('creates workspace members and a Japanese multi-member conversation', async () => {
    test.setTimeout(300_000)
    await page.screenshot({ path: test.info().outputPath('initial-desktop.png') })
    await phone.getByRole('button', { name: '戻る' }).click()
    await expect(phone.getByRole('link', { name: /メモ鳥/ }).first()).toBeVisible()
    await phone.screenshot({ path: test.info().outputPath('initial-phone.png') })
    await createAgent(page, 'research')
    await createAgent(page, 'reviewer')
    await createWorkspace(page, workspaceName, ['research', 'reviewer'], '根拠を添えて簡潔に返す。')
    await expect(page.getByRole('button', { name: 'research', exact: true })).toBeHidden()
    await sendMessage(page, 'この計画の弱点を挙げてください。')
    await expect(page.getByText('誰に送信しますか？')).toBeVisible()
    await page.getByRole('button', { name: /research\s*に送信/ }).click()
    await expect(page.getByText(/調査担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)
    await sendMessage(page, 'では評価指標を具体的にしてください。', undefined, true)
    await expect(
      page.locator('[data-role="peer"]').filter({ hasText: '調査担当です。' }),
    ).toHaveCount(2, { timeout: 60_000 })
    await waitIdle(page)
    await sendMessage(page, 'レビュー観点も追加してください。', 'reviewer')
    await expect(page.getByText(/レビュー担当です。/).first()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)
    await expect(page.getByText('研究メンバー', { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('practical-desktop.png') })
    await page.getByRole('button', { name: 'ワークスペースを編集' }).click()
    const edit = page.getByRole('dialog', { name: 'ワークスペースを編集' })
    await edit.getByLabel('名前').fill('未保存の名前')
    await page.setViewportSize({ width: 1120, height: 850 })
    const drawer = page.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(drawer).toBeVisible()
    await expect(edit.getByLabel('名前')).toHaveValue('未保存の名前')
    const header = edit.getByRole('heading')
    await header.dragTo(header, {
      sourcePosition: { x: 4, y: 10 },
      targetPosition: { x: 240, y: 10 },
      steps: 10,
    })
    await expect(edit.getByLabel('名前')).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(drawer).toBeHidden()
    await expect(edit.getByLabel('名前')).toHaveValue('未保存の名前')
    await page.keyboard.press('Escape')
    await expect(edit).toBeHidden()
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
      await expect(
        page.getByText(/fake-stream\[WSRECONNECT\] chunk-one chunk-two/).first(),
      ).toBeVisible({ timeout: 60_000 })
      await expect(page.getByRole('button', { name: '返信を停止' })).toHaveCount(0, {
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
    await expect(
      page
        .getByRole('region', { name: '会話履歴' })
        .getByText(/はじめまして、Kodamaです。/)
        .first(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/この計画の弱点/)).toHaveCount(0)
    await expect(page.getByText(/WSROOM1/)).toHaveCount(0)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible()
    await page.getByRole('button', { name: 'ワークスペースをアーカイブ' }).click()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/調査担当です。/).first()).toBeVisible()
    await page.reload()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('button', { name: 'ワークスペースを復元' }).click()
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible({
      timeout: 60_000,
    })
    await sendMessage(page, '再開後の確認です。', 'research')
    await expect(page.getByText(/再開後の確認です/).first()).toBeVisible({ timeout: 60_000 })
    await expect(
      page.getByText(/再開後の確認です。[\s\S]*根拠を確認して要点を整理/).last(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: '返信を停止', exact: true })).toHaveCount(0, {
      timeout: 60_000,
    })
  })

  test('phone layout supports list, detail drawer and conversation', async () => {
    test.setTimeout(300_000)
    await phone.goto('/')
    await waitTranscriptLoaded(phone)
    await expect(phone.getByRole('textbox').first()).toBeVisible({ timeout: 120_000 })
    await phone.getByRole('button', { name: '戻る' }).click()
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
    await phone.screenshot({ path: test.info().outputPath('practical-phone.png') })
    await phone.getByRole('button', { name: '一覧に戻る' }).click()
    await expect(phone.getByRole('heading', { name: 'ワークスペース' })).toBeVisible()
    await phone
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await phone.getByRole('button', { name: 'メンバーと詳細' }).click()
    const details = phone.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(details).toBeVisible()
    await expect(details.getByText('reviewer', { exact: true })).toBeVisible()
    await details.getByRole('button', { name: 'ワークスペースを編集' }).click()
    const edit = phone.getByRole('dialog', { name: 'ワークスペースを編集' })
    await expect(edit.getByLabel('名前')).toHaveValue(workspaceName)
    await phone.keyboard.press('Escape')
    await expect(edit).toBeHidden()
    await expect(details).toBeVisible()
    await details.getByRole('button', { name: '閉じる' }).click()
    await expect(details).toBeHidden()
    await sendMessage(phone, 'スマホからの確認です。', 'research')
    await expect
      .poll(async () => (await phone.getByText(/スマホからの確認です/).count()) >= 1, {
        timeout: 60_000,
      })
      .toBe(true)
    await expect(
      phone.getByText(/スマホからの確認です。[\s\S]*根拠を確認して要点を整理/).last(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(phone.getByRole('button', { name: '返信を停止', exact: true })).toHaveCount(0, {
      timeout: 60_000,
    })
  })
})
