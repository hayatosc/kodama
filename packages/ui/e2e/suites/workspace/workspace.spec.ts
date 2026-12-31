import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  waitHydrated,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'
import { setConfirmation } from '../../support/confirmation.ts'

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
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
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

async function chooseRecipients(page: Page, ...names: string[]): Promise<void> {
  await page.getByRole('button', { name: '宛先を選択' }).click()
  const picker = page.getByRole('group', { name: '宛先' })
  for (const name of names) {
    const option = picker.getByRole('button', { name, exact: true })
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
  }
  await picker.getByRole('button', { name: '完了' }).click()
  await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeFocused()
}

async function sendMessage(
  page: Page,
  content: string,
  mention?: string,
  reply = false,
): Promise<void> {
  if (mention !== undefined) await chooseRecipients(page, mention)
  if (reply) await page.getByRole('button', { name: 'このメッセージに返信' }).last().click()
  const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
  await composer.fill(content)
  await page.getByRole('button', { name: '送信', exact: true }).click()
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
    await phone.getByRole('button', { name: '一覧に戻る' }).click()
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
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect
      .poll(async () => (await page.getByText(/再現性は同じデータ分割で3回試行/).count()) >= 1, {
        timeout: 60_000,
      })
      .toBe(true)
    await waitIdle(page)
    await expect(page.getByText(workspaceName, { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('practical-desktop.png') })
    await page.getByRole('tab', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: 'ワークスペースを編集' }).click()
    const edit = page.getByRole('dialog', { name: 'ワークスペースを編集' })
    await edit.getByLabel('名前').fill('未保存の名前')
    await page.setViewportSize({ width: 1120, height: 850 })
    const tablet = page.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(tablet).toHaveCount(0)
    await expect(edit.getByLabel('名前')).toHaveValue('未保存の名前')
    const header = edit.getByRole('heading')
    await header.dragTo(header, {
      sourcePosition: { x: 4, y: 10 },
      targetPosition: { x: 240, y: 10 },
      steps: 10,
    })
    await expect(edit.getByLabel('名前')).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(tablet).toBeHidden()
    await expect(edit.getByLabel('名前')).toHaveValue('未保存の名前')
    await page.keyboard.press('Escape')
    await expect(edit).toBeHidden()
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
    await phone.screenshot({
      path: test.info().outputPath('members-phone.png'),
      animations: 'disabled',
    })
    await phone.getByRole('button', { name: '閉じる' }).click()
  })

  test('supports participation styles, selector routing, multi-mention and everyone', async () => {
    test.setTimeout(300_000)
    const membersPanel = page.getByRole('complementary')
    await membersPanel.getByRole('tab', { name: 'メンバー', exact: true }).click()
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

      await expect(page.getByRole('button', { name: '全員', exact: true })).toHaveCount(0)
      await chooseRecipients(page, 'research', 'reviewer')
      await expect(page.getByRole('button', { name: '宛先を変更: 2人' })).toBeVisible()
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

      await chooseRecipients(page, '全員')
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
      await expect.poll(() => events.slice(), { timeout: 15_000 }).toEqual(['send-request'])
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
      await expect(page.getByRole('button', { name: '宛先を選択' })).toBeVisible()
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
    const everyone = page.getByRole('button', { name: '宛先を変更: 全員' })
    await chooseRecipients(page, '全員')
    await expect(everyone).toBeVisible()
    await composer.fill('宛先切替の下書きです。')
    await page.getByRole('button', { name: 'このメッセージに返信' }).nth(1).click()
    await expect(everyone).toBeHidden()
    await expect(page.getByRole('button', { name: '返信先を解除' })).toBeVisible()
    await expect(composer).toHaveValue('宛先切替の下書きです。')
    await chooseRecipients(page, 'research')
    await expect(page.getByRole('button', { name: '宛先を変更: research' })).toBeVisible()
    await expect(page.getByRole('button', { name: '返信先を解除' })).toBeVisible()
    await expect(composer).toHaveValue('宛先切替の下書きです。')
    await composer.fill('明示宛先と返信先の併用です。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect(page.getByText('明示宛先と返信先の併用です。').first()).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByText(/researchへの返信: /).last()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/宛先: @research/).last()).toBeVisible({ timeout: 60_000 })
    await waitIdle(page)

    await chooseRecipients(page, '全員')
    await expect(everyone).toBeVisible()
    await page.getByRole('button', { name: 'このメッセージに返信' }).nth(1).click()
    await expect(everyone).toBeHidden()
    const everyoneBefore = await page.getByText('宛先: 全員').count()
    await composer.fill('返信先への確認です。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect(page.getByText(/researchへの返信: /).last()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('宛先: 全員')).toHaveCount(everyoneBefore)
    await waitIdle(page)

    await researchStyle.selectOption('mentioned')
    await expect(researchStyle).toHaveValue('mentioned')
    await reviewerStyle.selectOption('mentioned')
    await expect(reviewerStyle).toHaveValue('mentioned')
    await composer.fill('ピッカー二重送信の確認です。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect(page.getByText('誰に送信しますか？')).toBeVisible({ timeout: 60_000 })
    const pickerChoice = page.getByRole('button', { name: /research\s*に送信/ })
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
    await chooseRecipients(page, '全員')
    await expect(page.getByRole('button', { name: '宛先を変更: 全員' })).toBeVisible()
    const aside = page.getByRole('complementary')
    await aside.getByRole('button', { name: 'reviewer を外す' }).click()
    await expect(aside.getByRole('button', { name: 'reviewer を外す' })).toHaveCount(0, {
      timeout: 60_000,
    })
    await expect(page.getByRole('button', { name: /宛先を/ })).toHaveCount(0)
    await aside.getByRole('button', { name: /reviewer/ }).click()
    await expect(aside.getByRole('button', { name: 'reviewer を外す' })).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('button', { name: '宛先を選択' }).click()
    await expect(page.getByRole('button', { name: '全員' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await page.keyboard.press('Escape')
  })

  test('stops a multi-member round from the primary stop control', async () => {
    test.setTimeout(300_000)
    await fakeControl({ reset: true, hold: true })
    try {
      await chooseRecipients(page, 'research', 'reviewer')
      await page
        .getByRole('textbox', { name: 'メッセージ', exact: true })
        .fill('ラウンド停止テストです。')
      await page.getByRole('button', { name: '送信', exact: true }).click()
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
      const stopped = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith('/stopWorkspace'),
      )
      await page.getByRole('button', { name: '返信を停止', exact: true }).click()
      expect((await stopped).ok()).toBe(true)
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
      await expect(page).toHaveTitle(new RegExp(`${secondWorkspaceName} - Kodama$`))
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
    test(`keeps one waiting send going after returning from ${place}`, async () => {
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
        await page.getByRole('button', { name: '送信', exact: true }).click()
        if (place === 'DM') {
          await page
            .getByRole('link', { name: /Kodama/ })
            .first()
            .click()
          await expect(page).not.toHaveURL(/\/workspaces\//, { timeout: 60_000 })
          await expect(page.getByRole('region', { name: '会話履歴' })).toBeVisible({
            timeout: 60_000,
          })
        } else await openRoom(secondWorkspaceName)
        await openRoom(workspaceName)
        await expect(page.getByText('送信中', { exact: true })).toBeVisible()
        await composer.fill('次の文')
        await expect(page.getByRole('button', { name: '送信', exact: true })).toBeDisabled()
        expect(sends).toBe(0)
        gate.resolve()
        await expect(page.getByText('送信中', { exact: true })).toHaveCount(0, { timeout: 60_000 })
        await expect(sent).toHaveCount(1, { timeout: 60_000 })
        await expect(composer).toHaveValue('次の文')
        await composer.clear()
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
        .getByText(/Kodamaです。/)
        .first(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/3本の論文を比較/)).toHaveCount(0)
    await expect(page.getByText(/WSROOM1/)).toHaveCount(0)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible()
    await page.getByRole('tab', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: 'ワークスペースをアーカイブ' }).click()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    const report = page.getByText(/調査担当です。/).first()
    await report.scrollIntoViewIfNeeded()
    await expect(report).toBeVisible()
    await page.reload()
    await expect(page.getByText('アーカイブ済みのため新しいメッセージは送れません。')).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('tab', { name: '設定', exact: true }).click()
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
          await page.getByRole('tab', { name: '設定', exact: true }).click()
          await page.getByRole('button', { name: '記憶' }).click()
          const current = page.getByRole('dialog', { name: 'ワークスペースの記憶' })
          await expect(current).toBeVisible()
          const visible = await current
            .getByText(/企業向け専用製品/)
            .waitFor({ timeout: 5_000 })
            .then(
              () => true,
              () => false,
            )
          if (!visible) await current.getByLabel('閉じる').click()
          return visible
        },
        { timeout: 180_000, intervals: [15_000] },
      )
      .toBe(true)
    const dialog = page.getByRole('dialog', { name: 'ワークスペースの記憶' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(/あなたの発言/)).toBeVisible()
    await dialog.getByRole('button', { name: '出典を開く' }).click()
    await expect(dialog.getByText(/「この比較では企業向け専用製品/)).toBeVisible({
      timeout: 30_000,
    })
    await page.screenshot({ path: test.info().outputPath('memory-source.png') })
    await dialog.getByRole('button', { name: '出典を閉じる' }).click()
    await dialog.getByRole('button', { name: 'この記憶を編集' }).click()
    await dialog.getByLabel('記憶の内容').fill('比較では企業向け専用製品を除外する。')
    await dialog.getByLabel('移動先').selectOption({ label: 'メンバー: reviewer' })
    await expect(
      dialog.getByText(
        '移動後: reviewer が他のワークスペースや個別の会話でも使えるようになります。',
      ),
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
    await phone.getByRole('button', { name: '一覧に戻る' }).click()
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
    await expect(phone.getByRole('dialog', { name: 'メンバーと詳細' })).toBeVisible()
    const drawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(drawer.getByRole('button', { name: 'reviewer を外す' })).toBeVisible()
    await phone.setViewportSize({ width: 320, height: 730 })
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    try {
      const tabs = drawer.getByRole('tab')
      await expect(tabs).toHaveCount(4)
      for (const tab of await tabs.all()) await expect(tab).toBeInViewport({ ratio: 1 })
      await phone.screenshot({
        path: test.info().outputPath('members-zoom.png'),
        animations: 'disabled',
      })
    } finally {
      await phone.evaluate(() => {
        document.documentElement.style.removeProperty('font-size')
      })
      await phone.setViewportSize({ width: 390, height: 844 })
    }
    const participation = drawer.getByLabel('reviewer の参加スタイル')
    await participation.click()
    await expect(drawer.locator('select:open')).toBeVisible()
    await phone.keyboard.press('Escape')
    await expect(drawer.locator('select:open')).toHaveCount(0)
    await expect(drawer).toBeVisible()
    await participation.selectOption('mentioned')
    await expect(participation).toHaveValue('mentioned')
    await participation.selectOption('quiet')
    await expect(participation).toHaveValue('quiet')
    await drawer.getByRole('tab', { name: '設定', exact: true }).click()
    await drawer.getByRole('button', { name: 'ワークスペースを編集' }).click()
    const edit = phone.getByRole('dialog', { name: 'ワークスペースを編集' })
    await expect(edit.getByLabel('名前')).toHaveValue(workspaceName)
    await phone.keyboard.press('Escape')
    await expect(edit).toBeHidden()
    await expect(drawer).toBeVisible()
    await drawer.getByRole('button', { name: '記憶', exact: true }).click()
    const memoryDialog = phone.getByRole('dialog', { name: 'ワークスペースの記憶' })
    await expect(memoryDialog).toBeVisible()
    await expect(memoryDialog.getByText('比較では企業向け専用製品を除外する。')).toBeVisible({
      timeout: 30_000,
    })
    await memoryDialog.getByRole('button', { name: '出典を開く' }).click()
    await expect(memoryDialog.getByText(/「この比較では企業向け専用製品/)).toBeVisible({
      timeout: 30_000,
    })
    await expect(memoryDialog.getByRole('button', { name: '出典を閉じる' })).toBeFocused()
    await phone.screenshot({ path: test.info().outputPath('memory-phone.png') })
    await phone.keyboard.press('Escape')
    await expect(memoryDialog).toBeHidden()
    await expect(drawer).toBeVisible()
    await drawer.getByRole('button', { name: '記憶', exact: true }).click()
    await memoryDialog.getByRole('button', { name: 'この記憶を編集' }).click()
    await memoryDialog.getByRole('button', { name: 'キャンセル' }).click()
    await phone.keyboard.press('Escape')
    await expect(memoryDialog).toBeHidden()
    await expect(drawer).toBeVisible()
    await drawer.getByRole('button', { name: '閉じる' }).click()
    await expect(drawer).toBeHidden()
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
    await page.getByRole('tab', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: '記憶' }).click()
    const dialog = page.getByRole('dialog', { name: 'ワークスペースの記憶' })
    await expect(dialog.getByText('比較では企業向け専用製品を除外する。')).toBeVisible({
      timeout: 30_000,
    })
    await dialog.getByRole('button', { name: 'この記憶を削除' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'この記憶を削除しますか？' })
    await expect(confirm).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-delete-confirm.png') })
    await confirm.getByRole('button', { name: '削除', exact: true }).click()
    await expect(dialog.getByText('まだ何も覚えていません')).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: test.info().outputPath('memory-deleted.png') })
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  })

  test('carries a request from the workspace into the direct chat', async () => {
    test.setTimeout(300_000)
    await page.locator('form input[type="file"]').setInputFiles({
      name: '持ち物.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('水筒と帽子'),
    })
    await page
      .getByRole('textbox', { name: 'メッセージ', exact: true })
      .fill('持ち物を確認してください。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    const reply = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: '個別の会話で頼む' }) })
      .filter({ hasText: '持ち物を確認してください。' })
      .last()
    await reply.getByRole('button', { name: '個別の会話で頼む' }).click()
    await expect(page).toHaveURL(/\/agents\//)
    const composer = page.getByRole('textbox').first()
    await expect(composer).toHaveValue('持ち物を確認してください。', { timeout: 60_000 })
    await expect(composer).toBeFocused()
    await page.screenshot({ path: test.info().outputPath('direct-request.png') })
    const attached = page.getByRole('button', { name: '持ち物.txtを取り消す' })
    await expect(attached).toBeVisible()
    await attached.click()
    await composer.fill('')
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
  })

  test('notifies the device of an answer while the user looks elsewhere', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addInitScript(() => {
      const shown: string[] = []
      class DeviceNotification extends EventTarget {
        static permission = 'default'
        static async requestPermission(): Promise<string> {
          DeviceNotification.permission = 'granted'
          return 'granted'
        }
        constructor(title: string, options: NotificationOptions) {
          super()
          shown.push(`${title}: ${options.body}`)
        }
      }
      Object.assign(window, { Notification: DeviceNotification, shown })
    })
    const desk = await context.newPage()
    watch(desk, 'notified')
    const shown = () => desk.evaluate<string[]>('window.shown')
    const ask = async (text: string): Promise<void> => {
      await desk.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }).fill(text)
      await desk.getByRole('button', { name: '送信', exact: true }).click()
      await expect(desk.locator('[data-role="assistant"]').last()).toContainText(text)
      await waitIdle(desk)
    }
    await desk.goto('/')
    await waitTranscriptLoaded(desk)
    await desk.getByRole('button', { name: 'この端末で通知を受け取る' }).click()
    await expect(desk.getByRole('button', { name: 'この端末で通知を受け取る' })).toHaveCount(0)
    await ask('見ている間の質問')
    expect(await shown()).toEqual([])
    await desk.evaluate(() => {
      document.hasFocus = () => false
    })
    await ask('離れている間の質問')
    await expect.poll(shown).toEqual([expect.stringMatching(/^Kodama: .*離れている間の質問/)])
    await desk
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(desk.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await sendMessage(desk, '離れている間の確認です。')
    await expect
      .poll(async () => (await shown())[1], { timeout: 60_000 })
      .toMatch(new RegExp(`^${workspaceName}: .+: .+`))
    await context.close()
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
    const dmComposer = page.getByRole('textbox', { name: 'researchにメッセージ', exact: true })
    await expect(dmComposer).toBeVisible({ timeout: 60_000 })
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await dmComposer.fill('DM の好みを覚えて: レポートは箇条書きで書くこと。')
    await dmComposer.press('Enter')
    await expect(
      page.getByText('DM の好みを覚えて: レポートは箇条書きで書くこと。').first(),
    ).toBeVisible({ timeout: 60_000 })
    await expect(
      page
        .getByRole('region', { name: '会話履歴' })
        .getByText('承知しました。レポートは箇条書きで書きます。', { exact: true }),
    ).toBeVisible({ timeout: 120_000 })
    await waitIdle(page)
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await page.getByRole('tab', { name: '設定', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'ワークスペースの記憶' })
    await expect(async () => {
      if (await dialog.isVisible()) {
        const close = dialog.getByRole('button', { name: '閉じる', exact: true })
        if (await close.isVisible()) await close.click()
      }
      await page.getByRole('button', { name: '記憶' }).click()
      await expect(dialog.getByText('出典: research との個別の会話')).toBeVisible({ timeout: 5000 })
    }).toPass({ timeout: 120_000, intervals: [2000] })
    const dmCard = dialog
      .getByRole('listitem')
      .filter({ hasText: 'レポートは箇条書きで書くこと。' })
    await dmCard.getByRole('button', { name: '出典を開く' }).click()
    await expect(dialog.getByText('research との個別の会話', { exact: true })).toBeVisible()
    await expect(
      dialog.getByText(/^「DM の好みを覚えて: レポートは箇条書きで書くこと。」$/u),
    ).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('memory-dm-source.png') })
    await dialog.getByLabel('閉じる').click()
    await expect(dialog).not.toBeVisible()
    await page.getByRole('button', { name: '記憶' }).click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('レポートは箇条書きで書くこと。', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/^「/u)).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '出典を閉じる' })).toHaveCount(0)
  })

  test('rewrites handoffs by DM, confirms the revised proposal and follows receipts and deep links', async () => {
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
    const dm = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const sendDm = async (content: string) => {
      await dm.fill(content)
      await dm.press('Enter')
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
    const memo = '比較の前提・評価指標・計算条件の確認'
    const original = '前回の比較の続きとして、評価指標と計算条件を確認してください。'
    await expect(card.getByText(original)).toBeVisible()
    await expect(card.getByText(memo, { exact: false })).toHaveCount(0)
    await expect(card.getByRole('textbox')).toHaveCount(0)
    await scrollShot(page, card, shot('proposal-desktop.png'))
    const rewrite = card.getByRole('button', { name: '書き直しを頼む' })
    await dm.fill('途中の下書き')
    await rewrite.click()
    await expect(dm).toHaveValue('途中の下書き')
    await dm.clear()
    await rewrite.click()
    await expect(dm).toBeFocused()
    await expect(dm).toHaveValue(/「論文の比較」.*書き直して.*投稿せずに/)
    await expect(dm).toHaveValue(new RegExp(`元の依頼：${original}`))
    await page.keyboard.insertText('再現手順も加えて')
    await expect(dm).toHaveValue(/変更点：再現手順も加えて$/)
    await dm.fill(`お願いします。${await dm.inputValue()}`)
    await dm.press('Enter')
    await waitIdle(page)
    const editedText = '前回の比較の続きとして、評価指標・計算条件・再現手順を確認してください。'
    await expect(card.getByText(editedText)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: '投稿する', exact: true })).toHaveCount(1)
    await expect(page.getByText('提案を閉じました')).toBeVisible()
    await expect(card.getByText(memo, { exact: false })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '投稿を開く' })).toHaveCount(0)
    await scrollShot(page, card, shot('rewrite-desktop.png'))
    await card.getByRole('button', { name: '投稿する' }).evaluate((element: HTMLElement) => {
      element.click()
      element.click()
    })
    await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceId}\\?message=`), {
      timeout: 60_000,
    })
    const posted = page
      .locator('li[data-message-id] [data-slot="message"][data-role="user"]')
      .filter({ hasText: editedText })
    await expect(posted).toHaveCount(1, { timeout: 60_000 })
    await expect(posted).toBeVisible()
    await expect(page.getByText('メモを読み込みました', { exact: true })).toBeVisible()
    await expect(page.getByText(memo, { exact: false })).toHaveCount(0)
    await expect(page.getByText(original, { exact: true })).toHaveCount(0)
    await expect(page.getByText(/^Summary:/)).toHaveCount(0)
    const roomHeading = page.getByRole('heading', { name: workspaceName, level: 1 })
    await expect(posted).toBeInViewport()
    await expect(roomHeading).toBeInViewport({ ratio: 1 })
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
    await expect(posted).toBeInViewport({ timeout: 60_000 })
    await expect(roomHeading).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: '最新へ' })).toHaveCount(0)
    await page.reload()
    await expect(posted).toBeInViewport({ timeout: 60_000 })
    await expect(roomHeading).toBeInViewport({ ratio: 1 })
    await page.goto('/')
    await waitTranscriptLoaded(page)
    await sendDm('この比較の続きを新しい部屋で進めたい')
    const newCard = page.getByRole('region', { name: 'ワークスペースを開く提案' }).last()
    await expect(newCard).toBeVisible({ timeout: 60_000 })
    await expect(newCard.getByRole('button', { name: '作成して開く' })).toBeVisible()
    await scrollShot(page, newCard, shot('new-desktop.png'))
    await newCard.getByRole('button', { name: 'ここに残る' }).click()
    await expect(newCard.getByText('提案を閉じました')).toBeVisible({ timeout: 60_000 })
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
    await expect(
      multiCard.getByRole('radio', { name: /論文の比較.*短く、根拠を添えて返す。/ }),
    ).toBeVisible()
    await expect(multiCard.getByText('目的未設定')).toHaveCount(0)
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
    await chooseRecipients(page, 'research')
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true })
    await composer.fill('待ち一覧の確認用です。')
    await page.getByRole('button', { name: '送信', exact: true }).click()
    await expect(page.getByText('待ち一覧の確認用です。').first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('送信中', { exact: true })).toHaveCount(0)
    await page.goto('/')
    await waitTranscriptLoaded(page)
    const waitingButton = page.getByRole('button', { name: /^ワークスペース：返信中/ })
    await waitingButton.click()
    const waiting = page.getByRole('group', { name: '動きのあるワークスペース' })
    await expect(waiting).toBeVisible()
    await expect(waitingButton).toBeInViewport()
    await page.screenshot({ path: shot('waiting-desktop.png') })
    await waiting.getByRole('link').first().click()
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
    await expect(phone.getByText(editedText).first()).toBeInViewport({ timeout: 60_000 })
    await expect(phone.getByRole('heading', { name: workspaceName, level: 1 })).toBeInViewport({
      ratio: 1,
    })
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
    await expect(
      page
        .locator('[data-slot="transcript"]')
        .getByText('投稿先と依頼内容を確認してください。', { exact: true }),
    ).toBeVisible({ timeout: 60_000 })
    const candidateCard = page.getByRole('region', { name: 'ワークスペースへの投稿提案' }).last()
    await expect(candidateCard).toBeVisible({ timeout: 60_000 })
    await expect(candidateCard.getByRole('radio').first()).toBeChecked()
    await scrollShot(page, candidateCard, shot('candidate-initial-desktop.png'))
    await candidateCard.getByRole('radio').nth(1).check()
    await expect(candidateCard.getByRole('radio').nth(1)).toBeChecked()
    const candidateText = '比較対象の論文について、評価指標と計算条件を確認してください。'
    await expect(candidateCard.getByText(candidateText)).toBeVisible()
    await candidateCard.getByRole('button', { name: '書き直しを頼む' }).click()
    await expect(dm).toHaveValue(/「別室」への依頼文/)
    await dm.clear()
    await expect(candidateCard.getByRole('radio').nth(1)).toBeChecked()
    await scrollShot(page, candidateCard, shot('candidate-selected-desktop.png'))
    await candidateCard.getByRole('button', { name: '投稿する' }).click()
    await expect(page).toHaveURL(new RegExp(`/workspaces/${secondId}\\?message=`), {
      timeout: 60_000,
    })
    await expect(page.getByText(candidateText).first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('メモを読み込みました')).toHaveCount(0)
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
    const startWork = async (source: string, tools?: readonly string[]) => {
      const previousWork = new URL(page.url()).searchParams.get('work')
      const message = page
        .locator('li[data-message-id]')
        .filter({ hasText: source })
        .filter({ has: page.getByRole('button', { name: 'このメッセージで作業を依頼' }) })
        .last()
      await message.getByRole('button', { name: 'このメッセージで作業を依頼' }).click()
      const dialog = page.getByRole('dialog', { name: '作業を依頼' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('textbox')).toHaveCount(0)
      if (tools !== undefined) {
        await dialog.getByLabel('使える操作を絞る').check()
        const choices = dialog.getByRole('group', { name: '許可する操作' })
        for (const choice of await choices.getByRole('checkbox').all()) await choice.uncheck()
        for (const tool of tools) await choices.getByLabel(tool, { exact: true }).check()
      }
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
    await startWork('比較の進め方を整理する')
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
    await expect(page.getByRole('heading', { name: 'research からの質問' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(
      page.getByRole('complementary').getByRole('button', { name: '回答する' }),
    ).toHaveCount(0)
    await phone.goto(`/workspaces/${workspaceId}`)
    await expect(phone.getByRole('button', { name: '回答する' })).toBeInViewport({ timeout: 60000 })
    await phone.screenshot({ path: shot('work-question-phone.png') })
    const theme = await phone.evaluate(() => document.documentElement.dataset.theme)
    await phone.evaluate(() => {
      document.documentElement.dataset.theme = 'dark'
    })
    await phone.screenshot({ path: shot('work-question-phone-dark.png'), animations: 'disabled' })
    await phone.evaluate((theme) => {
      document.documentElement.dataset.theme = theme
    }, theme)
    await expect(page.getByText(/確認: 確認の依頼/)).toHaveCount(0)
    const row = page.locator(`[data-workspace-id="${workspaceId}"]`)
    await expect(row).toContainText('確認待ち')
    const pending = page.getByRole('button', { name: /確認待ちの作業 .*件を見る/ })
    if (await pending.isVisible()) await pending.click()
    await expect(page.getByRole('button', { name: '回答する' })).toBeInViewport()
    await page.screenshot({ path: shot('work-question-desktop.png') })
    await phone.getByRole('checkbox').first().check()
    await phone.getByRole('button', { name: '回答する' }).click()
    await expect(row).not.toContainText('確認待ち', { timeout: 60_000 })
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
    await setConfirmation(detailPanel, 'ask')
    const dmComposer = page.getByRole('textbox', { name: 'researchにメッセージ' })
    await dmComposer.fill('承認設定を保存')
    await dmComposer.press('Enter')
    await waitIdle(page)
    await page.reload()
    await waitTranscriptLoaded(page)
    await detailPanel.getByRole('tab', { name: 'できること' }).click()
    await expect(detailPanel.getByRole('combobox', { name: '実行時の確認' })).toHaveValue('ask')
    await page
      .getByRole('link', { name: new RegExp(workspaceName) })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: workspaceName, level: 1 })).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    await sendOperator('成果物を残す方針を確認する')
    await startWork('成果物を残す方針を確認する', ['ファイルの作成'])
    await page.getByRole('tab', { name: 'メンバー' }).click()
    await expect(page.getByRole('heading', { name: 'research からの承認依頼' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByRole('tab', { name: '作業', exact: true })).toHaveAccessibleDescription(
      '確認待ちの作業 1件',
    )
    await expect(page.getByText('許可する操作: ファイルの作成')).toBeVisible()
    await expect(page.getByText('対象: work-report.txt')).toBeVisible()
    await expect(page.getByText(/create_artifact/)).toHaveCount(0)
    await expect(page.getByText(/requires operator approval/)).toHaveCount(0)
    if (await pending.isVisible()) await pending.click()
    await expect(page.getByRole('button', { name: '承認', exact: true })).toBeInViewport()
    await page.screenshot({ path: shot('work-approval-desktop.png') })
    await expect(page.getByRole('textbox', { name: '承認の補足' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '拒否', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '承認', exact: true }).click()
    await page.getByRole('tab', { name: '作業', exact: true }).click()
    await page
      .getByRole('tabpanel')
      .getByRole('button', { name: /成果物を残す方針を確認する/ })
      .click()
    await expect(
      page
        .getByRole('heading', { name: '成果物を残す方針を確認する', level: 2 })
        .locator('..')
        .getByText('完了', { exact: true }),
    ).toBeVisible({ timeout: 60_000 })

    const next = page.getByRole('button', { name: '次の作業' })
    const previous = page.getByRole('button', { name: '前の作業' })
    const latestWork = page.url()
    await next.focus()
    await page.keyboard.press('Enter')
    await expect(page).not.toHaveURL(latestWork)
    await expect(next).toBeFocused()
    await previous.focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(latestWork)
    await expect(previous).toBeFocused()
    await expect(previous).toBeDisabled()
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
    await phone.goto(`/workspaces/${workspaceId}?work=${firstWork}`)
    await drawer.getByRole('button', { name: '完了報告を見る' }).click()
    await expect(drawer).toBeHidden()
    await expect(phone).toHaveURL(/\?message=/)
    await fakeControl({ reset: true }).catch(() => {})
  })

  test('keeps the reading position when prepending history and follows the latest across reflow', async () => {
    await page.setViewportSize({ width: 1440, height: 320 })
    try {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight))
        .toBe(0)
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    await phone.goto(new URL(page.url()).pathname)
    const history = phone.getByRole('region', { name: '会話履歴' })
    const older = history.getByRole('button', { name: '以前のメッセージを読み込む' })
    await expect(older).toBeVisible({ timeout: 60_000 })
    await history.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(phone.getByRole('button', { name: '最新へ' })).toBeVisible()
    const messages = history.locator('li[data-message-id]')
    const firstId = await messages.first().getAttribute('data-message-id')
    const anchor = history.locator(`li[data-message-id="${firstId}"]`)
    const offset = () => anchor.evaluate((element) => element.getBoundingClientRect().top)
    const previous = await offset()
    await older.click()
    await expect(messages.first()).not.toHaveAttribute('data-message-id', firstId ?? '')
    await expect.poll(async () => Math.abs((await offset()) - previous)).toBeLessThanOrEqual(1)
    await phone.getByRole('button', { name: '最新へ' }).click()
    const remaining = () =>
      history.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)
    await expect.poll(remaining).toBeLessThanOrEqual(1)
    await phone.setViewportSize({ width: 320, height: 640 })
    try {
      await expect.poll(remaining).toBeLessThanOrEqual(1)
      const draft = phone.getByRole('textbox', { name: 'メッセージ', exact: true })
      await draft.fill('長い下書きの折り返しを確認します。\n'.repeat(25))
      await expect.poll(remaining).toBeLessThanOrEqual(1)
      await draft.clear()
      await expect.poll(remaining).toBeLessThanOrEqual(1)
    } finally {
      await phone.setViewportSize({ width: 390, height: 844 })
    }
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
      await page.getByRole('tab', { name: '資料' }).click()
      await page.getByLabel('ファイルをアップロード').setInputFiles({
        name: '検索精度の比較.html',
        mimeType: 'text/html',
        buffer: Buffer.from(
          `<style>
            body{max-width:680px;margin:auto;padding:clamp(18px,5vw,44px);font:15px/1.85 system-ui;color:#283536}
            h1{font-size:26px;margin:6px 0}h2{font-size:18px;margin:32px 0 8px}small{color:#387971;font-weight:600}
            table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:right;border-bottom:1px solid #dce5e4;padding:10px 6px;font-variant-numeric:tabular-nums}
            th{background:#eff5f4}td:first-child,th:first-child{text-align:left}strong{color:#216960}
          </style>
          <small>評価レポート　／　文献検索</small><h1>検索精度の比較</h1>
          <p>評価データ100件を使い、キーワード検索と意味検索を比較しました。上位5件の再現率は <strong>0.68 から 0.82</strong> に改善しました。</p>
          <h2>検索結果の上位5件</h2><table><tr><th>指標</th><th>キーワード</th><th>意味検索</th></tr>
          <tr><td>再現率</td><td>0.68</td><td>0.82</td></tr><tr><td>適合率</td><td>0.74</td><td>0.79</td></tr>
          <tr><td>応答時間</td><td>85 ms</td><td>132 ms</td></tr></table>
          <h2>結果の読み方</h2><p>質問と論文で用語が異なる場合に、意味検索で関連文献を拾える例が増えました。一方、論文名や識別子が分かる場合には完全一致も有用です。</p>
          <h2>評価方法</h2><p>各質問に対して関連文献を事前に選び、同じ文献集合から検索しました。応答時間は検索処理の中央値です。</p>
          <h2>質問別の再現率</h2><table><tr><th>質問</th><th>キーワード</th><th>意味検索</th></tr>
          ${Array.from({ length: 100 }, (_, i) => `<tr><td>${i + 1}</td><td>${i < 68 ? 1 : 0}</td><td>${i < 82 ? 1 : 0}</td></tr>`).join('')}</table>`,
        ),
      })
      const preview = page.getByRole('region', { name: 'ファイルプレビュー' })
      await expect(preview).toBeVisible({ timeout: 60_000 })
      const frame = preview.locator('iframe[title="検索精度の比較.html"]')
      await expect(frame).toHaveAttribute('sandbox', '')
      await expect(frame).toHaveAttribute('srcdoc', /再現率/)
      const desktopFrame = preview.frameLocator('iframe[title="検索精度の比較.html"]')
      await expect(desktopFrame.locator('script')).toHaveCount(0)
      await expect(desktopFrame.locator('img[src]')).toHaveCount(0)
      await expect(desktopFrame.locator('a[href]')).toHaveCount(0)
      const viewer = page.getByRole('region', { name: '資料ビューア' })
      await expect(page.getByRole('tab', { name: '資料' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'DMの成果物を共有' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /検索精度の比較.html を削除/ })).toHaveCount(0)
      await expect(viewer.getByRole('heading', { name: '検索精度の比較.html' })).toHaveCount(1)
      await expect(desktopFrame.getByText('検索精度の比較', { exact: true })).toBeVisible()
      await expect(composer).toBeVisible()
      const width = () => frame.evaluate((node) => node.clientWidth)
      expect(await width()).toBeGreaterThan(800)
      expect(await frame.evaluate((node) => node.clientHeight)).toBeGreaterThan(780)
      await page.screenshot({ path: shot('file-preview-desktop.png') })
      const handle = viewer.getByRole('button', { name: '資料の幅を調整' })
      await handle.hover()
      await page.mouse.down()
      await page.mouse.move(720, 400, { steps: 6 })
      await page.mouse.up()
      await expect.poll(width).toBeLessThan(730)
      await handle.press('ArrowLeft')
      await expect.poll(width).toBeGreaterThan(740)
      await handle.dblclick()
      await expect.poll(width).toBeGreaterThan(800)
      await composer.fill('再現率について')
      await viewer.getByRole('button', { name: '資料を全画面表示' }).click()
      await expect(composer).toBeHidden()
      await expect.poll(width).toBeGreaterThan(1400)
      await page.screenshot({ path: shot('file-expanded-desktop.png') })
      await page.keyboard.press('Escape')
      await expect(composer).toHaveValue('再現率について')
      await composer.fill('')
      await viewer.getByRole('button', { name: 'このファイルについて依頼' }).click()
      const dialog = page.getByRole('dialog', { name: '作業を依頼' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel('検索精度の比較.html')).toBeChecked()
      const unreadable = dialog.getByText(/担当メンバーは添付ファイルを読めません/)
      await dialog.getByLabel('使える操作を絞る').check()
      await dialog.getByLabel('ファイルの読み込み').uncheck()
      await expect(unreadable).toBeVisible()
      await dialog.getByLabel('ファイルの読み込み').check()
      await expect(unreadable).toBeHidden()
      await dialog.getByLabel('使える操作を絞る').uncheck()
      const assignee = dialog.getByLabel('担当メンバー')
      await assignee.selectOption({ label: 'reviewer' })
      for (const width of [1120, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.getByRole('dialog', { name: 'メンバーと詳細' })).toHaveCount(0)
        await expect(dialog.getByLabel('検索精度の比較.html')).toBeChecked()
        await expect(assignee.locator('option:checked')).toHaveText('reviewer')
      }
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
      await page.getByRole('tab', { name: '資料' }).click()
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
      await phone.goto(`/workspaces/${workspaceId}`)
      const phoneViewer = phone.getByRole('region', { name: '資料ビューア' })
      const openOnPhone = async () => {
        await phone.getByRole('button', { name: 'メンバーと詳細' }).click()
        await phone.getByRole('tab', { name: '資料' }).click()
        await phone.getByRole('button', { name: '検索精度の比較.html' }).first().click()
        await expect(phoneViewer).toBeVisible({ timeout: 60000 })
        await expect(phone.getByRole('dialog', { name: 'メンバーと詳細' })).toHaveCount(0)
      }
      const roomUrl = phone.url()
      const download = '**/downloadWorkspaceFile'
      await phone.route(download, (route) =>
        route.fulfill({ json: { type: 'error', error: { status: 503, message: 'Unavailable' } } }),
      )
      try {
        await openOnPhone()
        await expect(phoneViewer.getByRole('alert')).toBeVisible()
      } finally {
        await phone.unroute(download)
      }
      await phoneViewer.getByRole('button', { name: '会話に戻る' }).click()
      await expect(phone).toHaveURL(roomUrl)
      await phone.goForward()
      await expect(phoneViewer).toBeVisible()
      const phoneFrame = phoneViewer.locator('iframe[title="検索精度の比較.html"]')
      await expect(phoneFrame).toHaveAttribute('sandbox', '')
      await expect(phoneFrame).toHaveAttribute('srcdoc', /再現率/)
      await expect(
        phoneViewer
          .frameLocator('iframe[title="検索精度の比較.html"]')
          .getByText('検索精度の比較', { exact: true }),
      ).toBeVisible({ timeout: 30_000 })
      expect(await phoneFrame.evaluate((node) => node.clientHeight)).toBeGreaterThan(720)
      await phone.screenshot({ path: shot('file-preview-phone.png') })
      const documentBody = phoneViewer.frameLocator('iframe').locator('body')
      await documentBody.evaluate(() => window.scrollTo(0, 650))
      await phoneViewer.getByRole('button', { name: '会話に戻る' }).click()
      await expect(phone.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible()
      await openOnPhone()
      await expect.poll(() => documentBody.evaluate(() => window.scrollY)).toBe(650)
      await phoneViewer.getByRole('button', { name: 'このファイルについて依頼' }).click()
      const phoneRequest = phone.getByRole('dialog', { name: '作業を依頼' })
      await expect(phoneRequest.getByLabel('検索精度の比較.html')).toBeChecked()
      await phone.screenshot({ path: shot('file-request-phone.png') })
      await phone.keyboard.press('Escape')
      await expect(phoneRequest).toBeHidden()
      await phoneViewer.getByRole('button', { name: 'このファイルについて依頼' }).click()
      await phoneRequest.getByLabel('検索精度の比較.html').uncheck()
      await phoneRequest.getByLabel('繰り返し依頼する').check()
      await phoneRequest.getByRole('button', { name: '確認へ' }).click()
      await page.getByRole('button', { name: 'ファイルを閉じる' }).click()
      const deleteButton = page.getByRole('button', { name: '検索精度の比較.html を削除' })
      await expect(deleteButton).toBeVisible({ timeout: 30_000 })
      await deleteButton.click()
      await page.getByRole('button', { name: '削除する' }).click()
      await expect(page.getByText('検索精度の比較.html')).toHaveCount(0, { timeout: 30_000 })
      await expect(phone.getByText(/ファイルは削除されたか利用できません/)).toBeAttached({
        timeout: 30_000,
      })
      await expect(phone.locator('iframe[title="検索精度の比較.html"]')).toHaveCount(0)
      await phoneRequest.getByRole('button', { name: '定期依頼を送る' }).click()
      await expect(phoneViewer).toBeHidden()
      const workDrawer = phone.getByRole('dialog', { name: 'メンバーと詳細' })
      await expect(workDrawer.getByText(/次回/).first()).toBeVisible({ timeout: 30_000 })
      await phone.keyboard.press('Escape')

      await page.getByLabel('ファイルをアップロード').setInputFiles({
        name: '確認メモ.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('共有ファイルの確認内容です。'),
      })
      await expect(viewer.getByRole('heading', { name: '確認メモ.txt' })).toBeVisible({
        timeout: 60_000,
      })
      await expect(preview.getByText('共有ファイルの確認内容です。')).toBeVisible()
      await expect(viewer.getByRole('button', { name: 'ダウンロード' })).toBeEnabled()
      await viewer.getByRole('button', { name: 'ファイルを閉じる' }).click()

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
      await page.getByRole('tab', { name: '資料' }).click()
      await page.getByRole('button', { name: 'DMの成果物を共有' }).click()
      await page.getByLabel('共有するメンバー').selectOption({ label: 'reviewer' })
      const artifactSelect = page.getByLabel('共有する成果物')
      await expect(artifactSelect.getByRole('option', { name: 'report.md' })).toBeAttached({
        timeout: 30_000,
      })
      const reportOption = artifactSelect.getByRole('option', { name: /^report\.md\s/ })
      await expect(reportOption).toBeAttached({ timeout: 30_000 })
      const reportLabel = await reportOption.evaluate((el) =>
        el instanceof HTMLOptionElement ? el.label : '',
      )
      const reportValue = await reportOption.evaluate((el) =>
        el instanceof HTMLOptionElement ? el.value : '',
      )
      expect(reportLabel).toMatch(/report\.md\s.+\d{2}:\d{2}/)
      await artifactSelect.selectOption({ value: reportValue })
      await page.getByRole('button', { name: '共有する', exact: true }).click()
      await expect(viewer.getByRole('heading', { name: 'report.md' })).toBeVisible({
        timeout: 30000,
      })
      await viewer.getByRole('button', { name: 'ファイルを閉じる' }).click()
      await expect(page.getByText(/DMから共有/).first()).toBeVisible({ timeout: 30_000 })

      for (const url of [desktopFileUrl, `/workspaces/${workspaceId}?file=missing-file-id`]) {
        await phone.goto(url)
        await expect(phoneViewer.getByText(/ファイルは削除されたか利用できません/)).toBeVisible({
          timeout: 30000,
        })
        await phoneViewer.getByRole('button', { name: '会話に戻る' }).click()
        await expect(phoneViewer).toBeHidden()
      }
    } finally {
      allowSandboxConsole = false
    }
  })

  test('starts, fires, pauses, resumes and cancels a recurring work', async () => {
    test.setTimeout(750_000)
    const button = (target: Page, name: string) => target.getByRole('button', { name, exact: true })
    const ask = '前回の比較を踏まえ、検索精度と長文要約の評価指標を査読してください。'
    const title = ask
    const card = (target: Page) =>
      target.locator('article:visible').filter({ hasText: title }).filter({ hasText: '担当 ' })
    const open = (target: Page) =>
      target
        .locator('li[data-message-id]')
        .filter({ hasText: ask })
        .getByRole('button', { name: 'このメッセージで作業を依頼' })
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
    await shot(page, 'assignee')
    await d.getByLabel('繰り返し依頼する').check()
    await expect(d.getByLabel('担当メンバー').locator('option:checked')).toHaveText('reviewer')
    await expect(d.getByRole('textbox')).toHaveCount(0)
    await d.getByLabel('頻度').selectOption({ label: '毎週' })
    await d.getByLabel('初回').selectOption({ label: '1分後' })
    const limit = d.getByLabel('実行上限')
    for (const value of ['', '0', '1.5', '101']) {
      await limit.fill(value)
      await limit.blur()
      await expect(limit).toHaveValue(value)
      await expect(limit).toHaveAttribute('aria-invalid', 'true')
      await expect(d.getByRole('button', { name: '確認へ' })).toBeDisabled()
    }
    await limit.fill('3')
    await limit.blur()
    await shot(page, 'schedule-configure')
    await d.getByRole('button', { name: '確認へ' }).click()
    await expect(d).toContainText('毎週')
    await expect(d).toContainText('上限 3 回')
    await expect(d).toContainText('reviewer')
    await shot(page, 'schedule-confirm')
    await page.setViewportSize({ width: 1120, height: 900 })
    const sheet = page.getByRole('dialog', { name: 'メンバーと詳細' })
    await expect(sheet).toHaveCount(0)
    const save = Promise.withResolvers<void>()
    await page.route(
      '**/createWorkSchedule',
      async (route) => {
        await save.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await d.getByRole('button', { name: '定期依頼を送る' }).click()
      await expect(d).toHaveAttribute('closedby', 'none')
      await page.keyboard.press('Escape')
      await page.mouse.click(4, 4)
      await expect(d).toBeVisible()
      await expect(d.getByRole('button', { name: '戻る' })).toBeDisabled()
    } finally {
      save.resolve()
    }
    await expect(d).toBeHidden({ timeout: 30_000 })
    await expect(sheet).toBeVisible()
    await expect(card(page)).toBeVisible({ timeout: 30000 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(sheet).toBeHidden()
    await expect(card(page)).toHaveCount(1, { timeout: 30_000 })
    await card(page).scrollIntoViewIfNeeded()
    await shot(page, 'schedule-ready')

    const url = page.url()
    await page.reload()
    await waitHydrated(page)
    await page.getByRole('tab', { name: '作業', exact: true }).click()
    await expect(card(page)).toBeVisible({ timeout: 30_000 })
    const link = card(page).getByRole('link', { name: /最新の結果.*完了/ })
    await expect(link).toBeVisible({ timeout: 155_000 })
    await expect(card(page)).toContainText('1回実行（最大3回）')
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
    await reopened.getByLabel('繰り返し依頼する').check()
    await reopened.getByRole('button', { name: '確認へ' }).click()
    await expect(reopened).toContainText('担当:')
    await expect(reopened).toContainText('research')
    await reopened.getByRole('button', { name: '戻る' }).click()
    await expect(reopened.getByLabel('担当メンバー').locator('option:checked')).toHaveText(
      'research',
    )
    await page.keyboard.press('Escape')
    await expect(reopened).toBeHidden()
    await page
      .getByRole('tabpanel')
      .getByRole('button', { name: '作業を依頼', exact: true })
      .click()
    const headerDialog = dialog(page)
    await expect(headerDialog.getByLabel('担当メンバー').locator('option:checked')).toHaveText(
      'reviewer',
    )
    await page.keyboard.press('Escape')
    await expect(headerDialog).toBeHidden()

    const pause = Promise.withResolvers<void>()
    await page.route(
      '**/controlWorkSchedule',
      async (route) => {
        await pause.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      const pauseButton = card(page).getByRole('button', { name: '一時停止' })
      await pauseButton.click()
      await expect(pauseButton).toBeDisabled()
      await open(page)
      await expect(d).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(d).toBeHidden()
    } finally {
      pause.resolve()
    }
    await expect(card(page).getByRole('button', { name: '再開' })).toBeVisible({
      timeout: 30_000,
    })
    await phone.goto(url)
    await waitHydrated(phone)
    await button(phone, 'メンバーと詳細').click()
    await phone.getByRole('tab', { name: '作業', exact: true }).click()
    await expect(card(phone)).toContainText('一時停止', { timeout: 30_000 })
    await card(phone).scrollIntoViewIfNeeded()
    await shot(phone, 'schedule-paused-phone')
    await card(phone).getByRole('button', { name: '再開' }).click()
    await expect(card(phone).getByRole('button', { name: '一時停止' })).toBeVisible({
      timeout: 30_000,
    })
    await card(phone).getByRole('button', { name: '中止' }).click()
    await phone.getByRole('alertdialog').getByRole('button', { name: '定期依頼を中止' }).click()
    await expect(card(phone).getByRole('button', { name: '中止' })).toHaveCount(0, {
      timeout: 30_000,
    })
    await expect(card(phone)).toContainText('中止')
    await card(phone).scrollIntoViewIfNeeded()
    await shot(phone, 'schedule-cancelled-phone')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url)
    await waitHydrated(page)
    await page.getByRole('tab', { name: '作業', exact: true }).click()
    await expect(card(page)).toContainText('中止', { timeout: 30_000 })
    await expect(card(page)).toContainText('1回実行（最大3回）')
  })
})
