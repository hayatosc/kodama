import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  waitHydrated,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const FAKE_KEY = 'sk-fake-e2e-key-0123456789'

async function createAgent(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '新しいエージェントを作成' }).click()
  await page.getByRole('button', { name: 'マニュアルで作成' }).click()
  const dialog = page.getByRole('dialog', { name: '新しいエージェントを作成' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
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
  const workspaceName = '論文の比較'

  const secondWorkspaceName = '別室'
  let allowSandboxConsole = false

  function watch(target: Page, label: string): void {
    target.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`))
    target.on('console', (message) => {
      if (message.type() === 'error') {
        if (
          allowSandboxConsole &&
          message.text() ===
            "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set."
        ) {
          return
        }
        errors.push(`${label} console: ${message.text()}`)
      }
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
    await createWorkspace(page, workspaceName, ['research', 'reviewer'], '短く、根拠を添えて返す。')
    await sendMessage(page, '論文の比較で最初に確認すべき点は？', 'research')
    await expect(page.getByText(/評価データと前提条件を揃えると/).first()).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    await sendMessage(page, '論文の比較の弱点を挙げてください。', 'reviewer')
    await expect(page.getByText(/比較の弱点は計算条件の差です/).first()).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    await page.getByRole('button', { name: 'このメッセージに返信' }).nth(1).click()
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    await composer.fill('再現性の確認方法も教えてください。')
    await page.getByRole('button', { name: '送信' }).click()
    await expect
      .poll(async () => (await page.getByText(/再現性は同じデータ分割で3回試行/).count()) >= 1, {
        timeout: 60_000,
      })
      .toBe(true)
    await waitIdle(page)
    await expect(page.getByText(workspaceName, { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('practical-desktop.png') })
    await phone
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(phone.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await expect(phone.getByText(/レビュー担当です。/).first()).toBeVisible({ timeout: 60_000 })
    const latestPhone = phone.getByRole('button', { name: '最新へ' })
    if (await latestPhone.isVisible().catch(() => false)) await latestPhone.click()
    await phone.screenshot({ path: test.info().outputPath('practical-phone.png') })
    await phone.getByRole('button', { name: 'メンバーと詳細' }).click()
    const drawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(drawer).toBeVisible()
    await phone.screenshot({ path: test.info().outputPath('members-phone.png') })
    await phone.getByRole('button', { name: '閉じる' }).click()
  })

  test('supports participation styles, selector routing, multi-mention and everyone', async () => {
    test.setTimeout(300_000)
    const membersPanel = page.getByRole('complementary')
    const researchStyle = membersPanel.getByLabel('research の参加スタイル')
    const reviewerStyle = membersPanel.getByLabel('reviewer の参加スタイル')
    await researchStyle.selectOption('proactive')
    await expect(researchStyle).toHaveValue('proactive')
    await reviewerStyle.selectOption('quiet')
    await expect(reviewerStyle).toHaveValue('quiet')

    await fakeControl({
      reset: true,
      selectorPrimary: 'research',
      selectorOptional: 'reviewer',
      optionalDecline: true,
    })
    try {
      await sendMessage(page, '論文比較の前提で揃えるべきものは？')
      await expect(page.getByText(/データ分割・前処理・計算環境の3点/).first()).toBeVisible({
        timeout: 60_000,
      })
      await waitIdle(page)
      await expect(page.getByText(/追加の補足を辞退/)).toHaveCount(0)
      await expect(page.getByText(/補足担当です。/)).toHaveCount(0)
      const routed = await fakeState()
      expect(routed.calls.filter((call) => call.kind === 'selector')).toHaveLength(1)

      const researchChip = page.getByRole('button', { name: 'research', exact: true })
      const reviewerChip = page.getByRole('button', { name: 'reviewer', exact: true })
      await researchChip.click()
      await reviewerChip.click()
      await sendMessage(page, '論文比較の弱点はどこにある？')
      await expect(page.getByText('宛先: @research @reviewer')).toBeVisible({ timeout: 60_000 })
      await expect(
        page.getByText(/データセットと評価指標の違いで単純比較できない/).first(),
      ).toBeVisible({
        timeout: 60_000,
      })
      await expect(page.getByText(/論文比較の弱点は計算条件の差です/).first()).toBeVisible({
        timeout: 60_000,
      })
      await waitIdle(page)

      await page.getByRole('button', { name: '全員', exact: true }).click()
      await sendMessage(page, '論文比較の進め方を教えてください。')
      await expect(page.getByText('宛先: 全員').first()).toBeVisible({ timeout: 60_000 })
      await expect(page.getByText(/精度と計算コストを表にまとめる手順/).first()).toBeVisible({
        timeout: 60_000,
      })
      await expect(page.getByText(/評価指標を定義してから各論文の前提を揃え/).first()).toBeVisible({
        timeout: 60_000,
      })
      await waitIdle(page)
      const latestDesktop = page.getByRole('button', { name: '最新へ' })
      if (await latestDesktop.isVisible().catch(() => false)) await latestDesktop.click()
      await page.screenshot({ path: test.info().outputPath('participation-desktop.png') })
      await expect(phone.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      await expect(phone.getByText('宛先: 全員').first()).toBeVisible({ timeout: 60_000 })
      const latestPhone = phone.getByRole('button', { name: '最新へ' })
      if (await latestPhone.isVisible().catch(() => false)) await latestPhone.click()
      await phone.screenshot({ path: test.info().outputPath('participation-phone.png') })
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('does not hold explicit sends for a pending participation save and waits for automatic routing', async () => {
    test.setTimeout(300_000)
    const heading = page.getByRole('heading', { name: workspaceName, level: 1 })
    if (!(await heading.isVisible().catch(() => false))) {
      await page
        .getByRole('link', { name: new RegExp(workspaceName) })
        .first()
        .click()
      await expect(heading).toBeVisible({ timeout: 60_000 })
    }
    const membersPanel = page.getByRole('complementary')
    const reviewerStyle = membersPanel.getByLabel('reviewer の参加スタイル')
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    let release: () => void = () => {}
    let gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let pendingSaves = 0
    const events: string[] = []
    const onRequest = (request: { url(): string }) => {
      if (!request.url().includes('/sendWorkspaceMessage')) return
      events.push('send-request')
    }
    const onResponse = (response: { url(): string; status(): number }) => {
      if (
        response.url().includes('/setWorkspaceMemberParticipation') &&
        response.status() === 200
      ) {
        events.push('save-response')
      }
    }
    page.on('request', onRequest)
    page.on('response', onResponse)
    await page.route(/setWorkspaceMemberParticipation/, async (route) => {
      pendingSaves += 1
      await gate
      await route.continue()
    })
    try {
      await reviewerStyle.selectOption('proactive')
      await expect.poll(() => pendingSaves, { timeout: 15_000 }).toBeGreaterThan(0)
      events.length = 0
      await sendMessage(page, '保存中でも明示宛先に届きます', 'research')
      await expect(page.getByText('保存中でも明示宛先に届きます').first()).toBeVisible({
        timeout: 30_000,
      })
      expect(events.slice()).toEqual(['send-request'])
      release()
      await expect
        .poll(() => events.slice(), { timeout: 15_000 })
        .toEqual(['send-request', 'save-response'])
      await waitIdle(page)
      await page.reload()
      await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      const reloadedProactive = page
        .getByRole('complementary')
        .getByLabel('reviewer の参加スタイル')
      await expect(reloadedProactive).toBeVisible({ timeout: 60_000 })
      await expect(reloadedProactive).toHaveValue('proactive')

      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      pendingSaves = 0
      events.length = 0
      await reviewerStyle.selectOption('normal')
      await expect.poll(() => pendingSaves, { timeout: 15_000 }).toBeGreaterThan(0)
      const researchChip = page.getByRole('button', { name: 'research', exact: true })
      if ((await researchChip.getAttribute('aria-pressed')) === 'true') await researchChip.click()
      await composer.fill('参加スタイル保存後に自動振り分けされます')
      await page.getByRole('button', { name: '送信', exact: true }).click()
      release()
      await expect(page.getByText('参加スタイル保存後に自動振り分けされます').first()).toBeVisible({
        timeout: 30_000,
      })
      await expect
        .poll(() => events.slice(), { timeout: 15_000 })
        .toEqual(['save-response', 'send-request'])
      await waitIdle(page)
      await page.reload()
      await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      const reloadedNormal = page.getByRole('complementary').getByLabel('reviewer の参加スタイル')
      await expect(reloadedNormal).toBeVisible({ timeout: 60_000 })
      await expect(reloadedNormal).toHaveValue('normal')
    } finally {
      release()
      page.off('request', onRequest)
      page.off('response', onResponse)
      await page.unroute(/setWorkspaceMemberParticipation/).catch(() => {})
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('keeps destination and draft consistent and sends once from the picker', async () => {
    test.setTimeout(300_000)
    const membersPanel = page.getByRole('complementary')
    const researchStyle = membersPanel.getByLabel('research の参加スタイル')
    const reviewerStyle = membersPanel.getByLabel('reviewer の参加スタイル')
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    const everyoneChip = page.getByRole('button', { name: '全員', exact: true })
    if ((await everyoneChip.getAttribute('aria-pressed')) !== 'true') await everyoneChip.click()
    await expect(everyoneChip).toHaveAttribute('aria-pressed', 'true')
    await composer.fill('宛先切替の下書きです。')
    await page.getByRole('button', { name: 'このメッセージに返信' }).nth(1).click()
    await expect(everyoneChip).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('button', { name: '返信先を解除' })).toBeVisible()
    await expect(composer).toHaveValue('宛先切替の下書きです。')
    const researchChip = page.getByRole('button', { name: 'research', exact: true })
    await researchChip.click()
    await expect(researchChip).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '返信先を解除' })).toBeVisible()
    await expect(composer).toHaveValue('宛先切替の下書きです。')
    await composer.fill('明示宛先と返信先の併用です。')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('明示宛先と返信先の併用です。').first()).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/返信先: research/).last()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/宛先: @research/).last()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)

    await everyoneChip.click()
    await expect(everyoneChip).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'このメッセージに返信' }).nth(1).click()
    await expect(everyoneChip).toHaveAttribute('aria-pressed', 'false')
    const everyoneBefore = await page.getByText('宛先: 全員').count()
    await composer.fill('返信先への確認です。')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText(/返信先: research/).last()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('宛先: 全員')).toHaveCount(everyoneBefore)
    await waitIdle(page)

    await researchStyle.selectOption('mentioned')
    await expect(researchStyle).toHaveValue('mentioned')
    await reviewerStyle.selectOption('mentioned')
    await expect(reviewerStyle).toHaveValue('mentioned')
    await composer.fill('ピッカー二重送信の確認です。')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('誰に返信しますか？')).toBeVisible({ timeout: 60_000 })
    const pickerChoice = page.getByRole('button', { name: 'research', exact: true })
    await pickerChoice.evaluate((element) => {
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await expect
      .poll(
        async () =>
          (await page
            .locator('[data-slot="message"][data-role="user"]')
            .filter({ hasText: 'ピッカー二重送信の確認です。' })
            .count()) === 1,
        {
          timeout: 60_000,
        },
      )
      .toBe(true)
    await expect
      .poll(
        async () =>
          (await page
            .locator('[data-slot="message"][data-role="peer"]')
            .filter({ hasText: /調査担当です。ピッカー二重送信の確認です。/ })
            .count()) === 1,
        { timeout: 60_000 },
      )
      .toBe(true)
    await waitIdle(page)
    const afterPicker = await fakeState()
    expect(
      afterPicker.calls.filter((call) =>
        call.lastUserText.includes('ピッカー二重送信の確認です。'),
      ),
    ).toHaveLength(1)
    await researchStyle.selectOption('proactive')
    await expect(researchStyle).toHaveValue('proactive')
    await reviewerStyle.selectOption('quiet')
    await expect(reviewerStyle).toHaveValue('quiet')
  })

  test('clears everyone selection when membership drops to one', async () => {
    test.setTimeout(300_000)
    await page.getByRole('button', { name: '全員' }).click()
    await expect(page.getByRole('button', { name: '全員' })).toHaveAttribute('aria-pressed', 'true')
    const aside = page.getByRole('complementary')
    await aside.getByRole('button', { name: 'reviewer を外す' }).click()
    await expect(aside.getByRole('button', { name: 'reviewer を外す' })).toHaveCount(0, {
      timeout: 60_000,
    })
    await expect(page.getByRole('button', { name: '全員' })).toHaveCount(0)
    await aside.getByRole('button', { name: /reviewer/ }).click()
    await expect(aside.getByRole('button', { name: 'reviewer を外す' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByRole('button', { name: '全員' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  test('stops a multi-member round from the primary stop control', async () => {
    test.setTimeout(300_000)
    await fakeControl({ reset: true, hold: true })
    try {
      await page.getByRole('button', { name: 'research', exact: true }).click()
      await page.getByRole('button', { name: 'reviewer', exact: true }).click()
      await page
        .getByRole('textbox', { name: 'メッセージ', exact: true })
        .fill('ラウンド停止テストです。')
      await page.getByRole('button', { name: '送信' }).click()
      await expect(page.getByRole('button', { name: 'このラウンドの返信を停止' })).toBeVisible({
        timeout: 60_000,
      })
      const roundStopButton = page.getByRole('button', { name: 'このラウンドの返信を停止' })
      const roundMessageId = await page
        .locator('li[data-message-id]')
        .filter({ has: roundStopButton })
        .getAttribute('data-message-id')
      if (roundMessageId === null) throw new Error('Missing round stop message id')
      await roundStopButton.click()
      const roundStopMessage = page.locator(`li[data-message-id="${roundMessageId}"]`)
      await expect(
        roundStopMessage.getByText('research の返信を停止しました。', { exact: true }),
      ).toBeVisible({ timeout: 60_000 })
      await expect(
        roundStopMessage.getByText('reviewer の返信を停止しました。', { exact: true }),
      ).toBeVisible({ timeout: 60_000 })
      await fakeControl({ hold: false })
      await waitIdle(page)
      await expect(page.getByText(/調査担当です。ラウンド停止テストです。/)).toHaveCount(0)
      await expect(page.getByText(/レビュー担当です。ラウンド停止テストです。/)).toHaveCount(0)
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('shows composing state and stops a running reply', async () => {
    test.setTimeout(300_000)
    await fakeControl({ reset: true, hold: true })
    try {
      await sendMessage(page, '停止テストです。', 'research')
      await expect(page.getByText('research が返信中…')).toBeVisible({ timeout: 60_000 })
      const stopButton = page.getByRole('button', { name: 'research の返信を停止' })
      const stopMessageId = await page
        .locator('li[data-message-id]')
        .filter({ has: stopButton })
        .getAttribute('data-message-id')
      if (stopMessageId === null) throw new Error('Missing stop message id')
      await stopButton.click()
      const stopMessage = page.locator(`li[data-message-id="${stopMessageId}"]`)
      await expect(
        stopMessage.getByText('research の返信を停止しました。', { exact: true }),
      ).toBeVisible({ timeout: 60_000 })
      await fakeControl({ hold: false })
      await waitIdle(page)
      await expect(page.getByText(/調査担当です。停止テストです。/)).toHaveCount(0)
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
  })

  test('shows pending recipient selection and stops it before replies start', async () => {
    test.setTimeout(300_000)
    await fakeControl({ reset: true, hold: true, selectorPrimary: 'research' })
    try {
      await sendMessage(page, '宛先検討の停止テストです。')
      await expect(page.getByText('宛先を検討中…')).toBeVisible({ timeout: 60_000 })
      await expect
        .poll(
          async () => (await fakeState()).calls.filter((call) => call.kind === 'selector').length,
        )
        .toBe(1)
      await page.getByRole('button', { name: '返信を停止', exact: true }).click()
      await expect(page.getByText('宛先を検討中…')).toHaveCount(0, { timeout: 60_000 })
      await fakeControl({ hold: false })
      await waitIdle(page)
      await expect(page.getByText(/調査担当です。宛先検討の停止テストです。/)).toHaveCount(0)
      const calls = (await fakeState()).calls
      expect(calls.filter((call) => call.kind === 'selector')).toHaveLength(1)
      expect(
        calls.filter((call) => call.kind === 'text' && !call.lastUserText.startsWith('Job:')),
      ).toHaveLength(0)
      await page.reload()
      await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      await expect(page.getByText(/調査担当です。宛先検討の停止テストです。/)).toHaveCount(0)
      await expect(page.getByText('宛先を検討中…')).toHaveCount(0)
    } finally {
      await fakeControl({ reset: true }).catch(() => {})
    }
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

  test('saves a queued participation change to the room where it was made', async () => {
    test.setTimeout(180_000)
    const openRoom = async (name: string) => {
      await page
        .getByRole('link', { name: new RegExp(name) })
        .first()
        .click()
      await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
    }
    const reviewerStyle = page.getByRole('complementary').getByLabel('reviewer の参加スタイル')
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let requested = 0
    let saved = 0
    const onResponse = (response: { url(): string; status(): number }) => {
      if (response.url().includes('/setWorkspaceMemberParticipation') && response.status() === 200)
        saved += 1
    }
    page.on('response', onResponse)
    await page.route(/setWorkspaceMemberParticipation/, async (route) => {
      requested += 1
      await gate
      await route.continue()
    })
    try {
      await openRoom(workspaceName)
      await expect(reviewerStyle).toHaveValue('normal')
      await reviewerStyle.selectOption('quiet')
      await expect.poll(() => requested, { timeout: 15_000 }).toBe(1)
      await reviewerStyle.selectOption('proactive')
      await openRoom(secondWorkspaceName)
      await expect(reviewerStyle).toHaveValue('normal')
      release()
      await expect.poll(() => saved, { timeout: 15_000 }).toBe(2)
      await page.reload()
      await expect(reviewerStyle).toHaveValue('normal', { timeout: 60_000 })
      await openRoom(workspaceName)
      await expect(reviewerStyle).toHaveValue('proactive', { timeout: 60_000 })
      await reviewerStyle.selectOption('normal')
      await expect.poll(() => saved, { timeout: 15_000 }).toBe(3)
    } finally {
      release()
      page.off('response', onResponse)
      await page.unroute(/setWorkspaceMemberParticipation/).catch(() => {})
    }
  })

  for (const place of ['別のルーム', 'DM'] as const) {
    test(`does not revive a waiting send after returning from ${place}`, async () => {
      test.setTimeout(180_000)
      const content = `${place}から戻った後の送信です。`
      const openRoom = async (name: string) => {
        await page
          .getByRole('link', { name: new RegExp(name) })
          .first()
          .click()
        await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
      }
      const reviewerStyle = page.getByRole('complementary').getByLabel('reviewer の参加スタイル')
      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
      const sent = page
        .locator('[data-slot="message"][data-role="user"]')
        .filter({ hasText: content })
      const gate = Promise.withResolvers<void>()
      let requested = 0
      let saved = 0
      let sends = 0
      const onResponse = (response: { url(): string }) => {
        if (response.url().includes('/setWorkspaceMemberParticipation')) saved += 1
      }
      const onRequest = (request: { url(): string }) => {
        if (request.url().includes('/sendWorkspaceMessage')) sends += 1
      }
      page.on('response', onResponse)
      page.on('request', onRequest)
      await page.route(/setWorkspaceMemberParticipation/, async (route) => {
        requested += 1
        await gate.promise
        await route.continue()
      })
      try {
        await openRoom(workspaceName)
        await reviewerStyle.selectOption('quiet')
        await expect.poll(() => requested, { timeout: 15_000 }).toBe(1)
        await composer.fill(content)
        await page.getByRole('button', { name: '送信' }).click()
        if (place === 'DM') {
          await page
            .getByRole('link', { name: /Kodama/ })
            .first()
            .click()
          await expect(page.getByRole('region', { name: '会話履歴' })).toBeVisible({
            timeout: 60_000,
          })
        } else await openRoom(secondWorkspaceName)
        await openRoom(workspaceName)
        await expect(composer).toHaveValue(content)
        await page.getByRole('button', { name: 'research', exact: true }).click()
        await page.getByRole('button', { name: '送信' }).click()
        await expect(sent).toHaveCount(1, { timeout: 60_000 })
        gate.resolve()
        await expect.poll(() => saved, { timeout: 15_000 }).toBe(1)
        await waitIdle(page)
        expect(sends).toBe(1)
        await page.reload()
        await expect(sent).toHaveCount(1, { timeout: 60_000 })
        await reviewerStyle.selectOption('normal')
        await expect.poll(() => saved, { timeout: 15_000 }).toBe(2)
      } finally {
        gate.resolve()
        page.off('response', onResponse)
        page.off('request', onRequest)
        await page.unroute(/setWorkspaceMemberParticipation/).catch(() => {})
      }
    })
  }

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
    await expect(page.getByText(/3本の論文を比較/)).toHaveCount(0)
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

  test('curates and edits workspace memory from the operator panel', async () => {
    test.setTimeout(300_000)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await sendMessage(page, 'この比較では企業向け専用製品を除外する。', 'research')
    await waitIdle(page)
    await expect(
      page
        .locator('[data-slot="message"][data-role="peer"]')
        .filter({ hasText: /調査担当です。[\s\S]*企業向け専用製品/ })
        .first(),
    ).toBeVisible({ timeout: 60_000 })
    await expect
      .poll(
        async () => {
          await page.reload()
          await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
            timeout: 60_000,
          })
          await page.getByRole('button', { name: 'メモリ' }).click()
          const current = page.getByRole('dialog', { name: 'Workspace のメモリ' })
          await expect(current).toBeVisible()
          const visible = await current
            .getByText(/企業向け専用製品/)
            .isVisible()
            .catch(() => false)
          if (!visible) await current.getByLabel('閉じる').click()
          return visible
        },
        { timeout: 180_000, intervals: [15_000] },
      )
      .toBe(true)
    const dialog = page.getByRole('dialog', { name: 'Workspace のメモリ' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(/オペレーターの発言/)).toBeVisible()
    await dialog.getByRole('button', { name: '出典を開く' }).click()
    await expect(dialog.getByText(/「この比較では企業向け専用製品/)).toBeVisible({
      timeout: 30_000,
    })
    await page.screenshot({ path: test.info().outputPath('memory-source.png') })
    await dialog.getByRole('button', { name: '出典を閉じる' }).click()
    await dialog.getByRole('button', { name: '編集' }).click()
    await dialog.getByLabel('メモリの内容').fill('比較では企業向け専用製品を除外する。')
    await dialog.getByLabel('移動先').selectOption({ label: 'メンバー: reviewer' })
    await expect(
      dialog.getByText('移動後: reviewer が他のルームやDMでも使えるようになります。'),
    ).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-move.png') })
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog.getByText('比較では企業向け専用製品を除外する。')).toBeVisible({
      timeout: 30_000,
    })
    await expect(dialog.getByText('メンバー: reviewer')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-desktop.png') })
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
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
    await expect(phone.getByRole('heading', { name: 'Workspace' })).toBeVisible()
    await phone
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await phone.getByRole('button', { name: 'メンバーと詳細' }).click()
    await expect(phone.getByRole('dialog', { name: 'メンバーと詳細' })).toBeVisible()
    const drawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(drawer.getByLabel('reviewer の参加スタイル')).toBeVisible()
    await drawer.getByLabel('reviewer の参加スタイル').selectOption('mentioned')
    await expect(drawer.getByLabel('reviewer の参加スタイル')).toHaveValue('mentioned')
    await drawer.getByLabel('reviewer の参加スタイル').selectOption('quiet')
    await expect(drawer.getByLabel('reviewer の参加スタイル')).toHaveValue('quiet')
    await phone.getByRole('button', { name: 'メモリ' }).click()
    const memoryDialog = phone.getByRole('dialog', { name: 'Workspace のメモリ' })
    await expect(memoryDialog).toBeVisible()
    await expect(memoryDialog.getByText('比較では企業向け専用製品を除外する。')).toBeVisible({
      timeout: 30_000,
    })
    await memoryDialog.getByRole('button', { name: '出典を開く' }).click()
    await expect(memoryDialog.getByText(/「この比較では企業向け専用製品/)).toBeVisible({
      timeout: 30_000,
    })
    await phone.screenshot({ path: test.info().outputPath('memory-phone.png') })
    await memoryDialog.getByRole('button', { name: '閉じる', exact: true }).click()
    await drawer.getByRole('button', { name: '閉じる' }).click()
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

  test('deletes workspace memory and shows the empty state', async () => {
    test.setTimeout(300_000)
    await page.reload()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('button', { name: 'メモリ' }).click()
    const dialog = page.getByRole('dialog', { name: 'Workspace のメモリ' })
    await expect(dialog.getByText('比較では企業向け専用製品を除外する。')).toBeVisible({
      timeout: 30_000,
    })
    await dialog.getByRole('button', { name: 'メモリを削除' }).click()
    await expect(dialog.getByText('このメモリを削除しますか？')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-delete-confirm.png') })
    await dialog.getByRole('button', { name: '削除する' }).click()
    await expect(dialog.getByText('まだメモリはありません。')).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: test.info().outputPath('memory-deleted.png') })
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  })

  test('shows a DM-origin memory source with natural Japanese conversation', async () => {
    test.setTimeout(300_000)
    await page
      .getByRole('link', { name: /research/ })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: 'research', level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    const dmComposer = page.getByRole('textbox', { name: 'researchにメッセージ' })
    await expect(dmComposer).toBeVisible({ timeout: 60_000 })
    await dmComposer.fill('DM の好みを覚えて: レポートは箇条書きで書くこと。')
    await dmComposer.press('Enter')
    await expect(
      page.getByText('DM の好みを覚えて: レポートは箇条書きで書くこと。').first(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(
      page.getByText('承知しました。レポートは箇条書きで書きます。', { exact: true }),
    ).toBeVisible({ timeout: 120_000 })
    await waitIdle(page)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    const dialog = page.getByRole('dialog', { name: 'Workspace のメモリ' })
    await expect(async () => {
      if (await dialog.isVisible()) {
        const close = dialog.getByRole('button', { name: '閉じる', exact: true })
        if (await close.isVisible()) await close.click()
      }
      await page.getByRole('button', { name: 'メモリ' }).click()
      await expect(dialog.getByText('出典・research とのDM')).toBeVisible({ timeout: 5000 })
    }).toPass({ timeout: 120_000, intervals: [2000] })
    const dmCard = dialog.getByText('レポートは箇条書きで書くこと。', { exact: true }).locator('..')
    await dmCard.getByRole('button', { name: '出典を開く' }).click()
    await expect(dialog.getByText('research とのDM', { exact: true })).toBeVisible()
    await expect(
      dialog.getByText(/^「DM の好みを覚えて: レポートは箇条書きで書くこと。」$/u),
    ).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-dm-source.png') })
    await dialog.getByLabel('閉じる').click()
    await expect(dialog).not.toBeVisible()
    await page.getByRole('button', { name: 'メモリ' }).click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('レポートは箇条書きで書くこと。', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/^「/u)).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '出典を閉じる' })).toHaveCount(0)
  })

  test('offers, edits, dismisses and follows natural handoff cards with receipts and deep links', async () => {
    test.setTimeout(300_000)
    const shot = (name: string) => test.info().outputPath(name)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    const workspaceHref = await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .getAttribute('href')
    const secondHref = await page
      .getByRole('link', { name: new RegExp(secondWorkspaceName) })
      .first()
      .getAttribute('href')
    const workspaceId = workspaceHref?.match(/\/workspaces\/([^/?#]+)/)?.[1] ?? ''
    const secondId = secondHref?.match(/\/workspaces\/([^/?#]+)/)?.[1] ?? ''
    expect(workspaceId).not.toBe('')
    expect(secondId).not.toBe('')
    const newName = '比較の次ステップ'
    await fakeControl({
      handoffWorkspaceId: workspaceId,
      handoffSecondWorkspaceId: secondId,
      handoffNewName: newName,
    })
    const sendDm = async (content: string) => {
      const composer = page.getByRole('textbox').first()
      await composer.fill(content)
      await composer.press('Enter')
      await waitIdle(page)
    }
    const scrollShot = async (target: Page, locator: ReturnType<Page['locator']>, path: string) => {
      await locator.scrollIntoViewIfNeeded()
      const box = await locator.boundingBox()
      const viewport = target.viewportSize()
      if (box !== null && viewport !== null) {
        expect(box.y).toBeGreaterThanOrEqual(0)
        expect(box.y).toBeLessThan(viewport.height)
      }
      await target.screenshot({ path })
    }
    await sendDm('前回の論文比較の続きはどこで話せる？')
    const card = page.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last()
    await expect(card).toBeVisible({ timeout: 60_000 })
    await expect(
      page
        .getByRole('main')
        .getByText('前回の比較は「論文の比較」で続けられます。', { exact: false })
        .last(),
    ).toBeVisible()
    await expect(page.getByText(/handoff-/)).toHaveCount(0)
    await scrollShot(page, card, shot('proposal-desktop.png'))
    await card.getByRole('button', { name: '編集' }).click()
    const editedText = '編集した比較依頼として、評価指標・計算条件・再現手順を確認してください。'
    const editedSummary = '編集した要約・比較の前提と指標の確認'
    await card.getByLabel('依頼内容').fill(editedText)
    await card.getByLabel('引き継ぐ要約').fill(editedSummary)
    await scrollShot(page, card, shot('edit-desktop.png'))
    await card.getByRole('button', { name: '投稿する' }).evaluate((element: HTMLElement) => {
      element.click()
      element.click()
    })
    await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceId}\\?message=`), {
      timeout: 60_000,
    })
    const postedText = editedText
    const posted = page.getByText(postedText).first()
    await expect(posted).toBeVisible({ timeout: 60_000 })
    await expect(
      page
        .locator('li[data-message-id]')
        .filter({ hasText: postedText })
        .filter({ has: page.locator('.items-end') }),
    ).toHaveCount(1)
    await expect(page.getByText(editedSummary).first()).toBeVisible()
    await expect(page.getByText(/^Summary:/)).toHaveCount(0)
    await page.screenshot({ path: shot('destination-desktop.png') })
    await page.goto('/')
    await waitTranscriptLoaded(page)
    const receipt = page.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last()
    await expect(receipt.getByText(/に投稿しました/)).toBeVisible({ timeout: 60_000 })
    await page.reload()
    await waitTranscriptLoaded(page)
    await expect(page).toHaveURL(/\/agents\//)
    await expect(
      page
        .getByRole('region', { name: 'ワークスペースへの投稿提案' })
        .last()
        .getByText(/に投稿しました/),
    ).toBeVisible({ timeout: 60_000 })
    await scrollShot(
      page,
      page.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last(),
      shot('receipt-desktop.png'),
    )
    await page
      .getByRole('region', { name: 'ワークスペースへの投稿提案' })
      .last()
      .getByRole('link', { name: '投稿を開く' })
      .click()
    await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceId}\\?message=`), {
      timeout: 60_000,
    })
    await expect(page.getByText(editedText).first()).toBeInViewport({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: '最新へ' })).toHaveCount(0)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await sendDm('この比較の続きを新しい部屋で進めたい')
    const newCard = page.getByRole('region', { name: 'ワークスペースを開く提案' }).last()
    await expect(newCard).toBeVisible({ timeout: 60_000 })
    await expect(newCard.getByRole('button', { name: '作成して開く' })).toBeVisible()
    await scrollShot(page, newCard, shot('new-desktop.png'))
    await newCard.getByRole('button', { name: 'ここに残る' }).click()
    await expect(newCard.getByText('ここに残りました')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('a[href^="/workspaces/"]').filter({ hasText: newName })).toHaveCount(
      0,
    )
    await sendDm('比較できる部屋をいくつか見せて')
    const multiCard = page
      .getByRole('region', { name: 'ワークスペースを開く提案' })
      .filter({ has: page.getByRole('radio') })
      .last()
    await expect(multiCard).toBeVisible({ timeout: 60_000 })
    await expect(multiCard.getByRole('radio')).toHaveCount(2)
    await expect(multiCard.getByRole('button', { name: '開く' })).toBeDisabled()
    await multiCard.getByRole('radio').nth(1).scrollIntoViewIfNeeded()
    await page.screenshot({ path: shot('multiple-desktop.png') })
    await multiCard.getByRole('radio').nth(1).check()
    await expect(multiCard.getByRole('button', { name: '開く' })).toBeEnabled()
    await multiCard.getByRole('button', { name: '開く' }).click()
    await expect(page).toHaveURL(new RegExp(`/workspaces/${secondId}`), { timeout: 60_000 })
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await fakeControl({ hold: true })
    await page.getByRole('button', { name: 'research', exact: true }).click()
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    await composer.fill('待ち一覧の確認用です。')
    await page.getByRole('button', { name: '送信' }).click()
    await expect(page.getByText('待ち一覧の確認用です。').first()).toBeVisible({ timeout: 60_000 })
    await page.goto('/')
    await waitTranscriptLoaded(page)
    const waitingButton = page.getByRole('button', { name: /待ち一覧/ })
    await waitingButton.click()
    const waiting = page.getByRole('region', { name: '待ち一覧' })
    await expect(waiting).toBeVisible()
    await expect(waiting.getByRole('button', { name: '開く' }).first()).toBeVisible({
      timeout: 60_000,
    })
    await page.screenshot({ path: shot('waiting-desktop.png') })
    await waiting.getByRole('button', { name: '開く' }).first().click()
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 60_000 })
    await fakeControl({ hold: false })
    await phone.goto('/')
    await waitTranscriptLoaded(phone)
    await expect(phone.getByRole('textbox').first()).toBeVisible({ timeout: 120_000 })
    const phoneCard = phone.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last()
    await expect(phoneCard.getByText(/に投稿しました/)).toBeVisible({ timeout: 60_000 })
    await scrollShot(phone, phoneCard, shot('receipt-phone.png'))
    await phoneCard.getByRole('link', { name: '投稿を開く' }).click()
    await expect(phone).toHaveURL(new RegExp(`/workspaces/${workspaceId}\\?message=`), {
      timeout: 60_000,
    })
    await expect(phone.getByText(editedText).first()).toBeVisible({ timeout: 60_000 })
    await phone.screenshot({ path: shot('destination-phone.png') })
    await phone.goBack()
    await expect(
      phone
        .getByRole('region', { name: 'ワークスペースへの投稿提案' })
        .last()
        .getByText(/に投稿しました/),
    ).toBeVisible({ timeout: 60_000 })
    await scrollShot(
      phone,
      phone.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last(),
      shot('receipt-return-phone.png'),
    )
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await sendDm('候補の部屋に比較依頼を送って')
    const candidateCard = page.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last()
    await expect(candidateCard).toBeVisible({ timeout: 60_000 })
    await expect(candidateCard.getByRole('radio').first()).toBeChecked()
    await candidateCard.getByRole('radio').nth(1).check()
    await expect(candidateCard.getByRole('radio').nth(1)).toBeChecked()
    await candidateCard.getByRole('button', { name: '編集' }).click()
    const candidateText = '2部屋目にだけ届く比較依頼です。評価指標と計算条件を確認してください。'
    await candidateCard.getByLabel('依頼内容').fill(candidateText)
    await expect(candidateCard.getByRole('radio').nth(1)).toBeChecked()
    await scrollShot(page, candidateCard, shot('candidate-edit-desktop.png'))
    await candidateCard.getByRole('button', { name: '投稿する' }).click()
    await expect(page).toHaveURL(new RegExp(`/workspaces/${secondId}\\?message=`), {
      timeout: 60_000,
    })
    await expect(page.getByText(candidateText).first()).toBeVisible({ timeout: 60_000 })
    await page.screenshot({ path: shot('candidate-destination-desktop.png') })
    await page.goto(`/workspaces/${workspaceId}`)
    await expect(page.getByText(editedText).first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(candidateText)).toHaveCount(0)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await fakeControl({ reset: true }).catch(() => {})
  })

  test('starts, pauses, resumes and answers work from the workspace UI', async () => {
    test.setTimeout(300_000)
    const shot = (name: string) => test.info().outputPath(name)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    const workspaceId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
    const sendOperator = async (content: string) => {
      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
      await composer.fill(content)
      await page.getByRole('button', { name: '送信', exact: true }).click()
      await expect(page.getByText(content).first()).toBeVisible({ timeout: 30_000 })
    }
    const startWork = async (source: string, context?: string, tools?: readonly string[]) => {
      const previousWork = new URL(page.url()).searchParams.get('work')
      const message = page
        .locator('li[data-message-id]')
        .filter({ hasText: source })
        .filter({ has: page.getByRole('button', { name: '作業を依頼' }) })
        .last()
      await message.getByRole('button', { name: '作業を依頼' }).click()
      const dialog = page.getByRole('dialog', { name: '作業を依頼' })
      await expect(dialog).toBeVisible()
      if (context !== undefined) await dialog.getByLabel('作業の文脈').fill(context)
      if (tools !== undefined) {
        await dialog.getByLabel('許可する操作を絞る（未チェックは既定の範囲）').check()
        for (const tool of tools) await dialog.getByLabel(tool, { exact: true }).check()
      }
      await dialog.getByRole('button', { name: '確認へ' }).click()
      await expect(dialog.getByText(/文脈:/)).toBeVisible()
      await dialog.getByRole('button', { name: '依頼する' }).click()
      await expect(dialog).toBeHidden({ timeout: 60_000 })
      await expect.poll(() => new URL(page.url()).searchParams.get('work')).not.toBe(previousWork)
      return new URL(page.url()).searchParams.get('work') ?? ''
    }
    await sendOperator('長文要約と検索精度の比較')
    const firstWork = await startWork('長文要約と検索精度の比較')
    expect(firstWork).not.toBe('')
    await expect(
      page.getByRole('heading', { name: '長文要約と検索精度の比較', level: 2 }),
    ).toBeVisible({ timeout: 60_000 })
    await expect(
      page
        .getByRole('heading', { name: '長文要約と検索精度の比較', level: 2 })
        .locator('..')
        .getByText(/完了/),
    ).toBeVisible({ timeout: 60_000 })
    await page.screenshot({ path: shot('work-detail-desktop.png') })
    await page.getByRole('button', { name: '会話へ戻る' }).click()
    await expect(page).not.toHaveURL(/\?work=/)
    await expect(
      page
        .locator('li[data-message-id]')
        .filter({ hasText: '長文要約と検索精度の比較' })
        .getByText('作業', { exact: true })
        .first(),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      page
        .getByText('検索精度は上位5件の再現率、長文要約は根拠を示せた文の割合で比較します。')
        .first(),
    ).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: shot('work-card-desktop.png') })

    await sendOperator('比較の進め方を整理する')
    await waitIdle(page)
    await fakeControl({ hold: true })
    await startWork('比較の進め方を整理する', '比較の進め方を確認する')
    await expect(
      page.getByRole('heading', { name: '比較の進め方を整理する', level: 2 }),
    ).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/進行中/).first()).toBeVisible({ timeout: 60_000 })
    await page.getByRole('button', { name: '一時停止' }).click()
    await expect(page.getByRole('button', { name: '再開' })).toBeVisible({ timeout: 60_000 })
    await fakeControl({ hold: false })
    await page.getByRole('button', { name: '再開' }).click()
    await expect(
      page
        .getByRole('heading', { name: '比較の進め方を整理する', level: 2 })
        .locator('..')
        .getByText(/完了/),
    ).toBeVisible({ timeout: 60_000 })
    await page.screenshot({ path: shot('work-paused-resumed-desktop.png') })

    await sendOperator('検索精度に絞る方針を確認する')
    await startWork('検索精度に絞る方針を確認する')
    await expect(page.getByRole('heading', { name: '質問' })).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('heading', { name: 'メンバー' })).toHaveCount(0)
    await expect(page.getByText(/確認: 確認の依頼/)).toHaveCount(0)
    await page.screenshot({ path: shot('work-question-desktop.png') })
    await page.getByRole('checkbox').first().check()
    await page.getByRole('button', { name: '回答する' }).click()
    await expect(
      page
        .getByRole('heading', { name: '検索精度に絞る方針を確認する', level: 2 })
        .locator('..')
        .getByText(/完了/),
    ).toBeVisible({ timeout: 60_000 })

    await page
      .getByRole('link', { name: /research/ })
      .first()
      .click()
    await waitTranscriptLoaded(page)
    const detailPanel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    await detailPanel.getByRole('tab', { name: 'できること' }).click()
    await detailPanel.getByRole('radio', { name: '毎回確認する' }).check()
    const dmComposer = page.getByRole('textbox', { name: 'researchにメッセージ' })
    await dmComposer.fill('承認設定を保存')
    await dmComposer.press('Enter')
    await waitIdle(page)
    await page.reload()
    await waitTranscriptLoaded(page)
    await detailPanel.getByRole('tab', { name: 'できること' }).click()
    await expect(detailPanel.getByRole('radio', { name: '毎回確認する' })).toBeChecked()
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    await sendOperator('成果物を残す方針を確認する')
    await startWork('成果物を残す方針を確認する', undefined, ['成果物の作成'])
    await expect(page.getByRole('heading', { name: '承認の確認' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText('許可する操作: 成果物の作成')).toBeVisible()
    await expect(page.getByText('対象: work-report.txt')).toBeVisible()
    await expect(page.getByText(/create_artifact/)).toHaveCount(0)
    await expect(page.getByText('理由: 実行前に確認が必要です')).toBeVisible()
    await page.screenshot({ path: shot('work-approval-desktop.png') })
    await page.getByRole('button', { name: '承認する' }).click()
    await expect(
      page
        .getByRole('heading', { name: '成果物を残す方針を確認する', level: 2 })
        .locator('..')
        .getByText(/完了/),
    ).toBeVisible({ timeout: 60_000 })

    await phone.goto(`/workspaces/${workspaceId}?work=${firstWork}`)
    const drawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(drawer).toBeVisible({ timeout: 60_000 })
    await expect(
      drawer.getByRole('heading', { name: '長文要約と検索精度の比較', level: 2 }),
    ).toBeVisible({ timeout: 60_000 })
    await phone.screenshot({ path: shot('work-detail-phone.png') })
    await drawer.getByRole('button', { name: '会話へ戻る' }).click()
    await expect(drawer).not.toBeVisible({ timeout: 30_000 })
    await expect(phone).not.toHaveURL(/\?work=/)
    await expect(phone.getByText('長文要約と検索精度の比較').first()).toBeInViewport({
      timeout: 30_000,
    })
    await phone.screenshot({ path: shot('work-return-phone.png') })
    await fakeControl({ reset: true }).catch(() => {})
  })

  test('shares, previews and reuses workspace files from the file panel', async () => {
    test.setTimeout(300_000)
    const shot = (name: string) => test.info().outputPath(name)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await createWorkspace(
      page,
      '共有ファイル検証',
      ['research', 'reviewer'],
      '共有ファイルを確認する。',
    )
    await waitIdle(page)
    const workspaceId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    await composer.fill('論文の比較で検索精度の比較を確認してください。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect(
      page.getByText('論文の比較で検索精度の比較を確認してください。').first(),
    ).toBeVisible({
      timeout: 30_000,
    })
    await waitIdle(page)
    try {
      allowSandboxConsole = true
      await page.locator('input[type="file"]').setInputFiles({
        name: '検索精度の比較.html',
        mimeType: 'text/html',
        buffer: Buffer.from(
          '<style>h1{font-size:16px;overflow-wrap:anywhere}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px;font-size:12px}</style><h1>検索精度の比較</h1><table><tr><th>指標</th><th>結果</th></tr><tr><td>再現率</td><td>0.82</td></tr><tr><td>根拠</td><td>評価データ100件</td></tr></table>',
        ),
      })
      const preview = page.getByRole('region', { name: 'ファイルプレビュー' })
      await expect(preview).toBeVisible({ timeout: 60_000 })
      await expect(preview.getByText('検索精度の比較.html').first()).toBeVisible()
      const frame = preview.locator('iframe[title="検索精度の比較.html"]')
      await expect(frame).toHaveAttribute('sandbox', '')
      await expect(frame).toHaveAttribute('srcdoc', /再現率/)
      const desktopFrame = preview.frameLocator('iframe[title="検索精度の比較.html"]')
      await expect(desktopFrame.locator('script')).toHaveCount(0)
      await expect(desktopFrame.locator('img[src]')).toHaveCount(0)
      await expect(desktopFrame.locator('a[href]')).toHaveCount(0)
      await page.screenshot({ path: shot('file-preview-desktop.png') })

      await preview.getByRole('button', { name: 'このファイルについて依頼' }).click()
      const dialog = page.getByRole('dialog', { name: '作業を依頼' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel('検索精度の比較.html')).toBeChecked()
      const unreadable = dialog.getByText(/担当メンバーは添付ファイルを読めません/)
      await dialog.getByLabel(/許可する操作を絞る/).check()
      await expect(unreadable).toBeVisible()
      await dialog.getByLabel('成果物の参照').check()
      await expect(unreadable).toBeHidden()
      await dialog.getByLabel(/許可する操作を絞る/).uncheck()
      await dialog.getByLabel('担当メンバー').selectOption({ label: 'reviewer' })
      await dialog.getByRole('button', { name: '確認へ' }).click()
      await expect(dialog.getByText(/添付ファイル:/)).toContainText('検索精度の比較.html')
      await dialog.getByRole('button', { name: '依頼する' }).click()
      await expect(dialog).toBeHidden({ timeout: 60_000 })
      const workHeading = page
        .getByRole('heading', { level: 2 })
        .filter({ hasText: '論文の比較で検索精度の比較を確認してください。' })
        .first()
      await expect(workHeading).toBeVisible({ timeout: 60_000 })
      await expect(workHeading.locator('..').getByText(/完了/)).toBeVisible({ timeout: 60_000 })
      await expect(workHeading.locator('..').getByText(/reviewer/)).toBeVisible()
      await expect(
        page.getByText('添付ファイルの検索精度の比較を確認しました。').first(),
      ).toBeVisible({
        timeout: 30_000,
      })
      await page.getByRole('button', { name: '会話へ戻る' }).click()
      await expect(preview).not.toBeVisible({ timeout: 30_000 })
      await page.getByRole('button', { name: '検索精度の比較.html' }).first().click()
      await expect(preview).toBeVisible({ timeout: 30_000 })
      await expect(frame).toHaveAttribute('sandbox', '')
      await expect(frame).toHaveAttribute('srcdoc', /再現率/)
      await expect(
        preview
          .frameLocator('iframe[title="検索精度の比較.html"]')
          .getByText('検索精度の比較', { exact: true }),
      ).toBeVisible({ timeout: 30_000 })
      const desktopFileUrl = page.url()
      await page.screenshot({ path: shot('file-attached-desktop.png') })
      await phone.goto(desktopFileUrl)
      const phoneDrawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
      await expect(phoneDrawer).toBeVisible({ timeout: 60_000 })
      await expect(phoneDrawer.getByRole('region', { name: 'ファイルプレビュー' })).toBeVisible({
        timeout: 60_000,
      })
      const phoneFrame = phoneDrawer.locator('iframe[title="検索精度の比較.html"]')
      await expect(phoneFrame).toHaveAttribute('sandbox', '')
      await expect(phoneFrame).toHaveAttribute('srcdoc', /再現率/)
      await expect(
        phoneDrawer
          .frameLocator('iframe[title="検索精度の比較.html"]')
          .getByText('検索精度の比較', { exact: true }),
      ).toBeVisible({ timeout: 30_000 })
      await phone.screenshot({ path: shot('file-preview-phone.png') })
      await page.getByRole('button', { name: 'ファイルを閉じる' }).click()
      const deleteButton = page.getByRole('button', { name: '検索精度の比較.html を削除' })
      await expect(deleteButton).toBeVisible({ timeout: 30_000 })
      await deleteButton.click()
      await page.getByRole('button', { name: '削除する' }).click()
      await expect(page.getByText('検索精度の比較.html')).toHaveCount(0, { timeout: 30_000 })
      await expect(phoneDrawer.getByText(/ファイルは削除されたか利用できません/)).toBeVisible({
        timeout: 30_000,
      })
      await expect(phoneDrawer.getByRole('region', { name: 'ファイルプレビュー' })).toHaveCount(0)

      await page.locator('input[type="file"]').setInputFiles({
        name: '確認メモ.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('共有ファイルの確認内容です。'),
      })
      await expect(page.getByText('確認メモ.txt').first()).toBeVisible({ timeout: 60_000 })
      const memoPreview = page.getByRole('region', { name: 'ファイルプレビュー' })
      await memoPreview.getByRole('button', { name: 'ファイルを閉じる' }).click()

      await page
        .getByRole('link', { name: /reviewer/ })
        .first()
        .click()
      await waitTranscriptLoaded(page)
      const dmComposer = page.getByRole('textbox', { name: 'reviewerにメッセージ' })
      await dmComposer.fill('[e2e:markdown]# DM共有メモ\n共有テスト')
      await dmComposer.press('Enter')
      await waitIdle(page)
      if (
        await page
          .getByRole('button', { name: '承認する' })
          .isVisible()
          .catch(() => false)
      ) {
        await page.getByRole('button', { name: '承認する' }).click()
        await waitIdle(page)
      }
      await expect(page.getByText(/fake-answer\[\[e2e:markdown\]# DM共有メモ/).first()).toBeVisible(
        { timeout: 60_000 },
      )
      await page
        .getByRole('link', { name: /共有ファイル検証/ })
        .first()
        .click()
      await expect(page.getByRole('heading', { name: '共有ファイル検証', level: 1 })).toBeVisible({
        timeout: 60_000,
      })
      await waitIdle(page)
      await page.getByRole('button', { name: 'DMの成果物を共有' }).click()
      await page.getByLabel('共有するメンバー').selectOption({ label: 'reviewer' })
      const artifactSelect = page.getByLabel('共有する成果物')
      await expect(artifactSelect.getByRole('option', { name: 'report.md' })).toBeAttached({
        timeout: 30_000,
      })
      const reportOption = artifactSelect.getByRole('option', { name: /^report\.md · / })
      await expect(reportOption).toBeAttached({ timeout: 30_000 })
      const reportLabel = await reportOption.evaluate((el) =>
        el instanceof HTMLOptionElement ? el.label : '',
      )
      const reportValue = await reportOption.evaluate((el) =>
        el instanceof HTMLOptionElement ? el.value : '',
      )
      expect(reportLabel).toMatch(/report\.md · .+\d{2}:\d{2}:\d{2}/)
      await artifactSelect.selectOption({ value: reportValue })
      await page.getByRole('button', { name: '共有する', exact: true }).click()
      await expect(page.getByText('DMから共有').first()).toBeVisible({ timeout: 30_000 })

      await phone.goto(desktopFileUrl)
      const reopenedPhoneDrawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
      await expect(reopenedPhoneDrawer).toBeVisible()
      await expect(
        reopenedPhoneDrawer.getByText(/ファイルは削除されたか利用できません/),
      ).toBeVisible({ timeout: 30_000 })
      await expect(reopenedPhoneDrawer.getByRole('button', { name: '戻る' })).toBeVisible()

      await phone.goto(`/workspaces/${workspaceId}?file=${encodeURIComponent('missing-file-id')}`)
      await expect(phone.getByRole('dialog', { name: 'メンバーと詳細' })).toBeVisible()
    } finally {
      allowSandboxConsole = false
    }
  })

  test('starts, fires, pauses, resumes and cancels a recurring work', async () => {
    test.setTimeout(750_000)
    const button = (target: Page, name: string) => target.getByRole('button', { name, exact: true })
    const title = '検索と要約の評価指標を見直す'
    const ask = '前回の比較を踏まえ、検索精度と長文要約の評価指標を査読してください。'
    const card = (target: Page) =>
      target.locator('article:visible').filter({ hasText: title }).filter({ hasText: '次回:' })
    const open = (target: Page) =>
      target
        .locator('li[data-message-id]')
        .filter({ hasText: ask })
        .getByRole('button', { name: '作業を依頼' })
        .first()
        .click()
    const dialog = (target: Page) => target.getByRole('dialog', { name: '作業を依頼' })
    const shot = (target: Page, name: string) =>
      target.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

    await page.setViewportSize({ width: 1440, height: 900 })
    await createWorkspace(
      page,
      '検索と要約の品質評価',
      ['research', 'reviewer'],
      '検索と要約の品質を別々の指標で確認する。',
    )
    await sendMessage(page, ask, 'reviewer')
    await expect(page.locator('li[data-message-id]')).toHaveCount(2, { timeout: 30_000 })
    await open(page)
    const d = dialog(page)
    await expect(d.getByLabel('繰り返し依頼する')).not.toBeChecked()
    await expect(d.getByLabel('担当メンバー').locator('option:checked')).toHaveText('reviewer')
    await d.getByLabel('繰り返し依頼する').check()
    await expect(d.getByLabel('担当メンバー').locator('option:checked')).toHaveText('reviewer')
    await d.getByLabel('作業タイトル').fill(title)
    await d
      .getByLabel('作業の文脈')
      .fill('検索は上位5件、要約は出典を示した文の割合を見てください。')
    await d.getByLabel('頻度').selectOption({ label: '毎週' })
    await d.getByLabel('初回').selectOption({ label: '1分後' })
    await d.getByLabel('実行上限').fill('3')
    await d.getByLabel('実行上限').blur()
    await shot(page, 'schedule-configure')
    await d.getByRole('button', { name: '確認へ' }).click()
    await expect(d).toContainText('毎週')
    await expect(d).toContainText('reviewer')
    await shot(page, 'schedule-confirm')
    await d.getByRole('button', { name: '定期依頼を送る' }).click()
    await expect(d).toBeHidden({ timeout: 30_000 })
    await expect(card(page)).toHaveCount(1, { timeout: 30_000 })
    await card(page).scrollIntoViewIfNeeded()
    await shot(page, 'schedule-ready')

    const url = page.url()
    await page.reload()
    await waitHydrated(page)
    await expect(card(page)).toBeVisible({ timeout: 30_000 })
    const link = card(page).getByRole('link', { name: /最新の結果.*完了/ })
    await expect(link).toBeVisible({ timeout: 155_000 })
    await expect(card(page)).toContainText(/1\s*\/\s*3/)
    await card(page).scrollIntoViewIfNeeded()
    await shot(page, 'schedule-result')
    const originalUrl = page.url()
    const [popup] = await Promise.all([
      page.context().waitForEvent('page'),
      link.click({ modifiers: ['ControlOrMeta'] }),
    ])
    await popup.waitForLoadState('domcontentloaded')
    expect(popup.url()).toContain('work=')
    await popup.close()
    expect(page.url()).toBe(originalUrl)
    await link.click()
    await expect(page).toHaveURL(/work=/)
    await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible({
      timeout: 30_000,
    })
    await button(page, '会話へ戻る').click()

    await open(page)
    const reopened = dialog(page)
    await expect(reopened.getByLabel('担当メンバー').locator('option:checked')).toHaveText(
      'reviewer',
    )
    await reopened.getByLabel('担当メンバー').selectOption({ label: 'research' })
    await reopened.getByRole('button', { name: '確認へ' }).click()
    await expect(reopened).toContainText('担当:')
    await expect(reopened).toContainText('research')
    await reopened.getByRole('button', { name: '戻る' }).click()
    await expect(reopened.getByLabel('担当メンバー').locator('option:checked')).toHaveText(
      'research',
    )
    await page.keyboard.press('Escape')
    await expect(reopened).toBeHidden()

    await button(page, '作業を依頼').click()
    const headerDialog = dialog(page)
    await expect(headerDialog.getByLabel('担当メンバー').locator('option:checked')).toHaveText(
      'reviewer',
    )
    await page.keyboard.press('Escape')
    await expect(headerDialog).toBeHidden()

    await card(page).getByRole('button', { name: '一時停止' }).click()
    await expect(card(page).getByRole('button', { name: '再開' })).toBeVisible({
      timeout: 30_000,
    })
    await phone.goto(url)
    await waitHydrated(phone)
    await button(phone, 'メンバーと詳細').click()
    await expect(card(phone)).toContainText('一時停止', { timeout: 30_000 })
    await card(phone).scrollIntoViewIfNeeded()
    await shot(phone, 'schedule-paused-phone')
    await card(phone).getByRole('button', { name: '再開' }).click()
    await expect(card(phone).getByRole('button', { name: '一時停止' })).toBeVisible({
      timeout: 30_000,
    })
    await card(phone).getByRole('button', { name: '中止' }).click()
    await expect(card(phone).getByRole('button', { name: '中止' })).toHaveCount(0, {
      timeout: 30_000,
    })
    await expect(card(phone)).toContainText('中止')
    await card(phone).scrollIntoViewIfNeeded()
    await shot(phone, 'schedule-cancelled-phone')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url)
    await waitHydrated(page)
    await expect(card(page)).toContainText('中止', { timeout: 30_000 })
    await expect(card(page)).toContainText(/1\s*\/\s*3/)
  })
})
