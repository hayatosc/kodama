import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test.describe.serial('§2 Responsive layout (phone/tablet)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Phone 390px: conversation, review history and return to the agent list', async () => {
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      const backButton = page.getByRole('button', { name: '一覧に戻る', exact: true })
      const agentNav = page.getByRole('navigation', { name: 'エージェント' })
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      const header = conversation.locator('header')
      const detailsButton = header.getByRole('button', { name: '詳細', exact: true })
      await expect(backButton).toBeVisible()
      await expect(conversation).toBeVisible()
      await expect(header.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(detailsButton).toBeVisible()
      await expect(agentNav).toHaveCount(0)

      await detailsButton.click()
      const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
      const memory = sheet.getByRole('tab', { name: '記憶' })
      await memory.click()
      const tabTop = await memory.evaluate((node) => node.getBoundingClientRect().top)
      await sheet.getByRole('tab', { name: 'できること' }).click()
      await expect(sheet.getByRole('tabpanel', { name: 'できること' })).toBeVisible()
      expect(await memory.evaluate((node) => node.getBoundingClientRect().top)).toBe(tabTop)
      await sheet.getByRole('button', { name: '閉じる' }).click()
      await expect(sheet).toBeHidden()
      await backButton.click()
      await expect(agentNav).toBeVisible()
      await expect(agentNav.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      await expect(agentNav.getByRole('button', { name: '設定', exact: true })).toBeVisible()
      await agentNav.getByRole('button', { name: 'レビュー', exact: true }).click()
      const list = page.getByRole('list', { name: 'レビュー一覧' })
      await expect(list).toBeVisible()
      await page.getByRole('button', { name: '絞り込み' }).click()
      await expect(page.getByRole('navigation', { name: 'レビューの絞り込み' })).toBeVisible()
      await page.goBack()
      await expect(list).toBeVisible()
      const filters = page.getByRole('button', { name: '絞り込み' })
      await filters.click()
      await expect(page.getByRole('button', { name: '閉じる', exact: true })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(filters).toBeFocused()
      await filters.click()
      await page.getByRole('button', { name: /^完了 / }).click()
      await expect(list).toBeVisible()
      await expect(page.getByRole('search')).toContainText('完了')
      const search = page.getByRole('searchbox', { name: 'レビューを検索' })
      await search.fill('kodama')
      await page.getByRole('button', { name: 'reviewer の詳細' }).click()
      const profile = page.getByRole('dialog', { name: 'reviewer の詳細' })
      await expect(profile).toBeVisible()
      await page.goBack()
      await expect(profile).toBeHidden()
      await expect(list).toBeVisible()
      await page.getByRole('button', { name: 'チャット', exact: true }).click()
      await expect(agentNav).toBeVisible()
      await page.goBack()
      await expect(search).toHaveValue('kodama')
      await expect(page.getByRole('search')).toContainText('完了')
      await page.goForward()
      await expect(agentNav).toBeVisible()
      const kodamaRow = agentNav.getByRole('link', { name: /Kodama/ }).first()
      await expect(kodamaRow).toBeVisible()
      await expect(kodamaRow).toHaveAttribute('aria-current', 'true')
      await kodamaRow.click()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: '一覧に戻る', exact: true })).toBeVisible()

      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(page.getByRole('navigation', { name: 'エージェント' })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'エージェントの詳細' })).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test('the agent menu opens at a right click and restores keyboard focus', async () => {
    const nav = page.getByRole('navigation', { name: 'エージェント' })
    const row = nav.getByRole('link', { name: /メイン Kodama/ })
    const trigger = nav.getByRole('button', { name: 'Kodama の操作' })
    const menu = page.getByRole('menu', { name: 'Kodama の操作' })
    await row.click({ button: 'right', position: { x: 24, y: 36 } })
    await expect(menu).toBeVisible()
    const origin = await row.evaluate((node) => node.getBoundingClientRect().left + 24)
    const left = await menu.evaluate((node) => node.getBoundingClientRect().left)
    expect(Math.abs(left - origin)).toBeLessThan(10)
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await row.press('Shift+F10')
    await expect(menu.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem').nth(1)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
  })

  test('phone controls stay clear of display cutouts after rotation', async ({ browser }) => {
    const phone = await browser.newPage({
      viewport: { width: 812, height: 375 },
      isMobile: true,
      hasTouch: true,
    })
    try {
      const device = await phone.context().newCDPSession(phone)
      let insets = { left: 44, right: 44, top: 0, bottom: 21 }
      async function expectSafe(control: Locator): Promise<void> {
        await expect(control).toBeVisible()
        await expect
          .poll(() =>
            control.evaluate((el, edges) => {
              const box = el.getBoundingClientRect()
              return {
                left: box.left >= edges.left,
                right: box.right <= innerWidth - edges.right,
                top: box.top >= edges.top,
                bottom: box.bottom <= innerHeight - edges.bottom,
              }
            }, insets),
          )
          .toEqual({ left: true, right: true, top: true, bottom: true })
      }
      await device.send('Emulation.setSafeAreaInsetsOverride', { insets })
      await phone.goto('/')
      await waitTranscriptLoaded(phone)
      const back = phone.getByRole('button', { name: '一覧に戻る', exact: true })
      const details = phone.getByRole('button', { name: '詳細', exact: true })
      await expectSafe(back)
      await expectSafe(details)
      await details.click()
      const sheet = phone.getByRole('dialog')
      const close = sheet.getByRole('button', { name: '閉じる', exact: true })
      await expectSafe(close)
      await close.click()
      await expect(sheet).toBeHidden()
      await back.click()
      const trigger = phone.getByRole('button', { name: 'Kodama の操作', exact: true })
      const menu = phone.getByRole('menu', { name: 'Kodama の操作' })
      await trigger.click()
      for (const portrait of [false, true, false, true]) {
        insets = portrait
          ? { left: 0, right: 0, top: 59, bottom: 34 }
          : { left: 44, right: 44, top: 0, bottom: 21 }
        await device.send('Emulation.setSafeAreaInsetsOverride', { insets })
        await phone.setViewportSize(
          portrait ? { width: 393, height: 852 } : { width: 812, height: 375 },
        )
        await expectSafe(menu)
        await expect
          .poll(async () => {
            const [a, b] = await Promise.all([trigger.boundingBox(), menu.boundingBox()])
            if (!a || !b) return false
            const gapX = Math.max(a.x - b.x - b.width, b.x - a.x - a.width)
            const gapY = Math.max(a.y - b.y - b.height, b.y - a.y - a.height)
            const gap = Math.max(gapX, gapY)
            return gap >= 0 && gap < 12
          })
          .toBe(true)
      }
      await phone.keyboard.press('Escape')
      const settings = phone.getByRole('button', { name: '設定', exact: true })
      await expectSafe(settings)
      await settings.click()
      await expectSafe(sheet)
    } finally {
      await phone.close()
    }
  })

  test('a touch keyboard can insert a newline before sending with the arrow', async ({
    browser,
  }) => {
    const touch = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    try {
      await touch.goto('/')
      await waitTranscriptLoaded(touch)
      const input = touch.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
      await expect(input).toHaveAttribute('enterkeyhint', 'enter')
      await input.fill('発表の下書き')
      await input.press('Enter')
      await expect(input).toHaveValue('発表の下書き\n')
      await input.pressSequentially('2.')
      await touch.setViewportSize({ width: 1024, height: 768 })
      await expect(input).toHaveValue('発表の下書き\n2.')
      await expect(input).toHaveAttribute('enterkeyhint', 'enter')
      await touch.setViewportSize({ width: 390, height: 844 })
      await touch.getByRole('button', { name: '送信', exact: true }).tap()
      await expect(input).toHaveValue('')
      await expect(
        touch.locator('[data-role="user"]').filter({ hasText: '発表の下書き' }).last(),
      ).toContainText(/発表の下書き\n2\./u)
      await waitIdle(touch)
    } finally {
      await touch.close()
    }
  })

  test('the conversation title and draft stay available across all three layouts', async () => {
    const conversation = page.getByRole('main', { name: 'Kodama との会話' })
    const header = conversation.locator('header')
    const sidebar = page.getByRole('navigation', { name: 'エージェント' })
    const details = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
    const composer = conversation.getByRole('textbox', { name: 'Kodamaにメッセージ' })
    const draft = '画面を切り替えても残す下書き'
    await composer.fill(draft)
    for (const width of [1023, 1024, 1279, 1280, 1024, 1023]) {
      await page.setViewportSize({ width, height: 680 })
      await expect(sidebar).toBeVisible({ visible: width >= 1024 })
      await expect(details).toBeVisible({ visible: width >= 1280 })
      await expect(header).toBeVisible({ visible: width < 1280 })
      await expect(header.getByRole('button', { name: '一覧に戻る', exact: true })).toBeVisible({
        visible: width < 1024,
      })
      await expect(conversation.getByRole('heading', { name: 'Kodama', exact: true })).toHaveCount(
        1,
      )
      if (width < 1280) {
        await expect(header.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
        const toggle = header.getByRole('button', { name: '詳細', exact: true })
        await toggle.click()
        await expect(drawer).toBeVisible()
        await drawer.getByRole('button', { name: '閉じる' }).click()
        await expect(drawer).toBeHidden()
        await expect(toggle).toBeFocused()
      }
      await expect(composer).toHaveValue(draft)
      await composer.focus()
    }
    await composer.clear()
    await page.setViewportSize({ width: 1280, height: 800 })
  })

  test('only the tab content scrolls in a short details sheet', async () => {
    await page.setViewportSize({ width: 812, height: 320 })
    const header = page.getByRole('main').locator('header')
    await expect(header).toBeVisible()
    const inside = await header.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect()
      const status = element.querySelector('p')?.getBoundingClientRect()
      return status && status.top > top && status.bottom < bottom
    })
    expect(inside).toBe(true)
    await header.getByRole('button', { name: '詳細' }).click()
    const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
    for (const name of ['詳細', 'できること', '記憶', '詳細']) {
      const tab = sheet.getByRole('tab', { name })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await expect(sheet.getByRole('tabpanel', { name })).toBeVisible()
      await expect
        .poll(() =>
          sheet
            .locator('[data-slot="profile-panel"]')
            .evaluate(({ parentElement: node }) => [
              node && node.scrollHeight - node.clientHeight,
              node && node.scrollWidth - node.clientWidth,
            ]),
        )
        .toEqual([0, 0])
    }
    await sheet.getByRole('button', { name: '閉じる' }).click()
    await expect(sheet).toBeHidden()
  })

  test('the rename field fits narrow phones and Escape returns to the open sheet', async () => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.getByRole('main').getByRole('button', { name: '詳細', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
    const rename = sheet.getByRole('button', { name: 'Kodama の名前を変更' })
    await rename.click()
    const name = sheet.getByRole('textbox', { name: 'エージェント名' })
    await expect(name).toBeFocused()
    await expect(sheet.getByRole('button', { name: '名前を保存' })).toBeDisabled()
    expect(await name.evaluate((node) => node.clientWidth)).toBeGreaterThan(180)
    const draft = '資料を整理するエージェント'
    await name.fill(draft)
    await page.setViewportSize({ width: 1280, height: 800 })
    const inline = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const inlineName = inline.getByRole('textbox', { name: 'エージェント名' })
    await expect(inlineName).toHaveValue(draft)
    await expect(inlineName).toBeFocused()
    await page.setViewportSize({ width: 320, height: 640 })
    await expect(name).toHaveValue(draft)
    await expect(name).toBeFocused()
    await expect(sheet.getByRole('button', { name: '名前を保存' })).toBeEnabled()
    await name.press('Escape')
    await expect(rename).toBeFocused()
    await rename.click()
    await name.fill('変更中の名前')
    await page.mouse.click(8, 8)
    await expect(sheet).toBeHidden()
    await page.getByRole('main').getByRole('button', { name: '詳細', exact: true }).click()
    await expect(rename).toBeVisible()
    await sheet.getByRole('button', { name: '閉じる' }).click()
    await expect(sheet).toBeHidden()
  })

  test('changing width keeps the active sidebar form and search in place', async () => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const sidebar = page.locator('[data-slot="sidebar"]')
    const create = page.getByRole('button', { name: '新しいエージェントを作成', exact: true })
    await create.click()
    await page
      .locator('[data-slot="dropdown-menu-item"]:visible', { hasText: '名前を付けて作成' })
      .click()
    const dialog = page.getByRole('dialog', { name: '新しいエージェントを作成' })
    const name = dialog.getByRole('textbox')
    await name.fill('集計係')

    await page.setViewportSize({ width: 640, height: 360 })
    await expect(sidebar).toHaveAttribute('data-mobile', 'true')
    await expect(name).toHaveValue('集計係')
    await expect(name).toBeFocused()
    expect(await dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0)
    await name.press('Escape')
    await expect(dialog).toBeHidden()

    await create.click()
    await page
      .locator('[data-slot="dropdown-menu-item"]:visible', { hasText: 'プリセットから作成' })
      .click()
    const presets = page.getByRole('dialog', { name: 'プリセットから作成' })
    await expect(presets).toBeVisible()
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect(sidebar).not.toHaveAttribute('data-mobile', 'true')
    await expect(presets).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(presets).toBeHidden()

    await page.getByRole('button', { name: '検索' }).click()
    const search = page.getByRole('searchbox', { name: '検索' })
    await search.fill('ｋｏｄａｍａ')
    await page.setViewportSize({ width: 1023, height: 768 })
    await expect(sidebar).toHaveAttribute('data-mobile', 'true')
    await expect(search).toHaveValue('ｋｏｄａｍａ')
    await expect(search).toBeFocused()
    await search.press('Enter')
    await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
  })

  test('memory search follows the active pane without covering an active conversation', async () => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const inline = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const drawer = page.getByRole('dialog', { name: 'Kodama の詳細' })
    const search = page.getByRole('searchbox', { name: '記憶を検索' })
    await inline.getByRole('tab', { name: '記憶' }).click()
    const empty = inline.getByText('まだ何も覚えていません', { exact: true })
    await expect(search.or(empty)).toBeVisible()
    if (await empty.isVisible()) {
      const input = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
      await expect(search).toHaveCount(0)
      await input.fill('[e2e:remember] [fact] 調査の依頼')
      await input.press('Enter')
      await expect(inline.getByText('調査の依頼', { exact: true })).toBeVisible()
    }
    await search.fill('調査')

    await page.setViewportSize({ width: 1100, height: 720 })
    await expect(drawer).toBeVisible()
    await expect(search).toHaveValue('調査')
    await expect(search).toBeFocused()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(drawer).toBeHidden()
    await expect(inline).toBeVisible()
    await expect(search).toHaveValue('調査')
    await expect(search).toBeFocused()

    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
    await composer.focus()
    await expect(composer).toBeFocused()
    await page.setViewportSize({ width: 768, height: 650 })
    await expect(page.getByRole('button', { name: '一覧に戻る', exact: true })).toBeVisible()
    await expect(drawer).toBeHidden()
    await expect(composer).toBeFocused()
  })

  test('settings actions and the create form fit a tablet with navigation', async () => {
    await page.setViewportSize({ width: 768, height: 650 })
    await page.getByRole('button', { name: '一覧に戻る', exact: true }).click()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const nav = page.getByRole('navigation', { name: '設定の項目' })
    await nav.getByRole('button', { name: 'エージェント', exact: true }).click()
    const list = page.getByRole('region', { name: 'エージェント一覧' })
    await page.getByRole('searchbox', { name: 'エージェント一覧を検索' }).fill('Kodama')
    const row = list.getByRole('row').filter({ hasText: 'Kodama' })
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: 'アーカイブ' })).toHaveCount(0)
    expect(await list.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
    await row.getByRole('link', { name: 'Kodama' }).click()
    const settings = page.getByRole('dialog')
    await expect(settings.getByRole('button', { name: '一時停止', exact: true })).toBeInViewport({
      ratio: 1,
    })
    await settings.getByRole('button', { name: 'エージェントの一覧へ戻る', exact: true }).click()
    await page.getByRole('button', { name: '新しいエージェント', exact: true }).click()
    await page
      .locator('[data-slot="dropdown-menu-item"]:visible', { hasText: '名前を付けて作成' })
      .click()
    const dialog = page.getByRole('dialog', { name: '新しいエージェントを作成' })
    await expect(dialog.getByRole('textbox')).toBeFocused()
    await page.setViewportSize({ width: 320, height: 360 })
    await dialog.getByRole('textbox').fill('調査係')
    await expect(dialog.getByRole('button', { name: '作成' })).toBeEnabled()
    expect(
      await dialog.evaluate((node) => [
        node.scrollHeight - node.clientHeight,
        node.scrollWidth - node.clientWidth,
      ]),
    ).toEqual([0, 0])
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.keyboard.press('Escape')
  })

  test('credential fields fit the panel and keyboard navigation returns to the filtered service', async () => {
    await page.setViewportSize({ width: 768, height: 650 })
    await page.goto('/#settings/credentials')
    const dialog = page.getByRole('dialog', { name: '設定', exact: true })
    const custom = dialog.getByText('カタログにない提供元', { exact: true })
    await custom.click()
    await dialog.getByLabel('提供元', { exact: true }).fill('openai')
    const secret = dialog.getByLabel('キー', { exact: true })
    await secret.fill('abc')
    await expect(dialog.getByText(/キーは8文字以上/)).toBeVisible()
    for (const width of [768, 812, 1024, 390]) {
      await page.setViewportSize({ width, height: 650 })
      await expect.poll(() => secret.evaluate((input) => input.clientWidth)).toBeGreaterThan(160)
      expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
    }
    await custom.click()
    const providers = dialog.getByRole('searchbox', { name: 'プロバイダーを検索' })
    await providers.fill('openai')
    const connected = dialog.getByRole('button', { name: '接続済み', exact: true })
    await connected.click()
    const service = dialog.getByRole('button', { name: 'OpenAI の設定' })
    await service.press('Enter')
    await expect(dialog.getByRole('heading', { name: 'API キー' })).toBeVisible()
    await dialog.getByRole('button', { name: '認証情報の一覧へ戻る' }).press('Enter')
    await expect(service).toBeFocused()
    await expect(providers).toHaveValue('openai')
    await expect(connected).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('button', { name: '設定の項目へ戻る' }).press('Enter')
    await expect(dialog.getByRole('button', { name: '認証情報', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })
})
