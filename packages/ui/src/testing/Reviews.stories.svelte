<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import Reviews from './Reviews.svelte'

  const { Story } = defineMeta({
    title: 'Screens/Reviews',
    component: Reviews,
    parameters: {
      layout: 'fullscreen',
      viewport: {
        options: {
          tablet: { name: 'Tablet', styles: { width: '1100px', height: '820px' }, type: 'tablet' },
          phone: { name: 'Phone', styles: { width: '390px', height: '844px' }, type: 'mobile' },
          narrow: {
            name: 'Narrow phone',
            styles: { width: '280px', height: '568px' },
            type: 'mobile',
          },
          small: {
            name: 'Small phone',
            styles: { width: '320px', height: '568px' },
            type: 'mobile',
          },
        },
      },
    },
  })
</script>

<Story name="Overview" />
<Story
  name="Stress"
  args={{ initial: 'stress' }}
  globals={{ viewport: { value: 'small' } }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    if (!import.meta.env.DEV) return
    const controls = within(canvas.getByRole('group', { name: 'Review data' }))
    const previous = controls.getByRole('button', { pressed: true })
    await userEvent.click(controls.getByRole('button', { name: 'Worst case' }))
    const list = canvas.getByRole('list', { name: 'レビュー一覧' })
    await expect(list.scrollWidth).toBe(list.clientWidth)
    await userEvent.click(within(list).getByRole('button', { name: /#124381/ }))
    const detail = canvas.getByRole('region', { name: 'レビュー詳細' })
    await expect(within(detail).getByRole('button', { name: '未対応 128' })).toBeVisible()
    await expect(detail.scrollWidth).toBe(detail.clientWidth)
    await userEvent.click(canvas.getByRole('button', { name: 'レビュー一覧に戻る' }))
    await userEvent.click(previous)
  }}
/>
<Story
  name="Empty"
  args={{ initial: 'empty' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('レビューはまだありません')).toBeVisible()
    const details = canvas.queryByRole('button', { name: 'reviewer の詳細' })
    if (details) await userEvent.click(details)
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('heading', { name: 'reviewer' })).toBeVisible()
    await expect(page.queryByRole('tab', { name: '記憶' })).toBeNull()
    await userEvent.click(page.getByRole('tab', { name: 'できること' }))
    await expect(page.getByText('すべての指摘をGitHubの該当行に投稿する')).toBeVisible()
  }}
/>
<Story name="Agents" args={{ initial: 'agents' }} />
<Story
  name="Switch modes"
  globals={{ viewport: { value: 'tablet' } }}
  args={{ initial: 'agents' }}
  play={async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(page.getByRole('button', { name: 'レビュー' }))
    await expect(page.getByRole('button', { name: 'レビュー', current: true })).toBeVisible()
    await expect(page.getByRole('list', { name: 'レビュー一覧' })).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: 'チャット' }))
    await expect(page.getByRole('textbox', { name: 'Kodamaにメッセージ' })).toBeVisible()
  }}
/>
<Story
  name="Many repositories"
  args={{ initial: 'busy' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const list = canvas.getByRole('list', { name: 'レビュー一覧' })
    list.scrollTop = list.scrollHeight
    const position = list.scrollTop
    await expect(position).toBeGreaterThan(0)
    const last = within(list).getByRole('button', { name: /team-15\/api #336/ })
    last.focus()
    await userEvent.keyboard('{Enter}')
    const back = canvas.getByRole('button', { name: 'レビュー一覧に戻る' })
    await expect(back).toHaveFocus()
    await userEvent.click(back)
    await expect(list.scrollTop).toBe(position)
    await expect(last).toHaveFocus()
    await userEvent.click(canvas.getByRole('button', { name: 'チャット' }))
    await userEvent.click(canvas.getByRole('button', { name: 'レビュー' }))
    await expect(canvas.getByRole('list', { name: 'レビュー一覧' }).scrollTop).toBe(position)
  }}
/>
<Story
  name="Filter"
  globals={{ viewport: { value: 'small' } }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const search = canvas.getByRole('searchbox', { name: 'レビューを検索' })
    await userEvent.type(search, '＃１５２')
    const menu = canvas.queryByRole('button', { name: '絞り込み' })
    if (menu) await userEvent.click(menu)
    await userEvent.click(
      within(canvas.getByRole('navigation', { name: 'レビューの絞り込み' })).getByRole('button', {
        name: /^team\/mobile /,
      }),
    )
    const list = within(canvas.getByRole('list', { name: 'レビュー一覧' }))
    expect(list.getAllByRole('button')).toHaveLength(1)
    await userEvent.click(list.getByRole('button', { name: /team\/mobile #152/ }))
    await expect(canvas.getByText('重複した通知のテストがない')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'レビュー一覧に戻る' }))
    await expect(search).toHaveValue('＃１５２')
    if (menu) {
      const chip = canvas.getByRole('button', { name: 'team/mobile の絞り込みを解除' })
      await userEvent.click(chip)
      await expect(chip).not.toBeInTheDocument()
      await expect(search).toHaveFocus()
      await expect(canvas.getByRole('button', { name: /hayatosc\/kodama #152/ })).toBeVisible()
    }
  }}
/>
<Story
  name="Retry settings from list"
  args={{ retrySave: fn() }}
  play={async ({ canvasElement, args }) => {
    const alert = within(within(canvasElement).getByRole('alert'))
    await expect(alert.getByText('設定を保存できませんでした。')).toBeVisible()
    await userEvent.click(alert.getByRole('button', { name: 'もう一度保存' }))
    await expect(args.retrySave).toHaveBeenCalledOnce()
  }}
/>
<Story name="Reviewing" args={{ initial: 'running' }} />
<Story name="Settings" globals={{ viewport: { value: 'tablet' } }} args={{ initial: 'settings' }} />
<Story
  name="Retry mobile settings save"
  globals={{ viewport: { value: 'phone' } }}
  args={{ initial: 'settings', retrySave: fn() }}
  play={async ({ args, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const drawer = within(await page.findByRole('dialog', { name: 'reviewer の詳細' }))
    await expect(drawer.getByText('設定を自動保存できませんでした')).toBeVisible()
    await userEvent.click(drawer.getByRole('button', { name: 'もう一度保存' }))
    await expect(args.retrySave).toHaveBeenCalledOnce()
  }}
/>
<Story
  name="Findings"
  args={{ initial: 'detail' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const page = within(canvasElement.ownerDocument.body)
    const detail = within(canvas.getByRole('region', { name: 'レビュー詳細' }))
    await userEvent.click(detail.getByRole('button', { name: '却下 1' }))
    await expect(detail.getByText('結果が0件でも次のページを取得する')).toBeVisible()
    await expect(detail.getByText(/呼び出し元で次のページ/)).toBeVisible()
    await userEvent.click(detail.getByRole('button', { name: 'すべて 5' }))
    await expect(detail.getByText('検索結果の先頭20件が表示されない')).toBeVisible()
    const details = canvas.queryByRole('button', { name: 'reviewer の詳細' })
    if (details) await userEvent.click(details)
    await expect(await page.findByRole('button', { name: 'モデル Ember 1.1' })).toBeVisible()
    if (details) await userEvent.click(page.getByRole('button', { name: '閉じる' }))
  }}
/>
<Story
  name="Model unavailable"
  globals={{ viewport: { value: 'phone' } }}
  args={{ initial: 'unavailable' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const page = within(canvasElement.ownerDocument.body)
    await expect(canvas.getByText('Muse Ember 1.1 は現在選べません')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'モデルを変更' }))
    await userEvent.click(await page.findByRole('option', { name: /openai/i }))
    await waitFor(() => expect(canvas.queryByText('Muse Ember 1.1 は現在選べません')).toBeNull())
  }}
/>
<Story
  name="No provider connected"
  args={{ initial: 'disconnected', onopencredentials: fn() }}
  play={async ({ args, canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '認証情報を登録' }))
    await expect(args.onopencredentials).toHaveBeenCalledOnce()
  }}
/>
<Story
  name="Long names and code"
  globals={{ viewport: { value: 'phone' } }}
  args={{ initial: 'long' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const heading = canvas.getByRole('heading', { level: 1, name: /#12847$/ })
    await expect(within(heading).getByText('#12847').getBoundingClientRect().right).toBeLessThan(
      canvasElement.getBoundingClientRect().right,
    )
    await expect(canvas.getByText(/4時間0分/)).toBeVisible()
    await expect(canvas.getByText('retryLimit')).toBeVisible()
    await expect(await canvas.findByText('attempt < retryLimit')).toBeVisible()
    await waitFor(() => expect(canvas.queryByText(/`/)).toBeNull())
  }}
/>
<Story name="Completed" args={{ initial: 'completed' }} />
<Story name="Mobile" globals={{ viewport: { value: 'phone' } }} />
<Story
  name="Narrow"
  globals={{ viewport: { value: 'narrow' } }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    for (const name of ['チャット', 'レビュー'])
      await expect(canvas.getByRole('button', { name })).toBeVisible()
    const main = canvas.getByRole('main')
    await expect(main.scrollWidth).toBe(main.clientWidth)
    await userEvent.click(canvas.getByRole('button', { name: /hayatosc\/kodama #152/ }))
    await expect(main.scrollWidth).toBe(main.clientWidth)
  }}
/>
<Story
  name="Mobile detail"
  globals={{ viewport: { value: 'small' } }}
  args={{ initial: 'detail' }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const detail = canvas.getByRole('region', { name: 'レビュー詳細' })
    for (const summary of detail.querySelectorAll('details:not([open]) summary')) {
      await userEvent.click(summary)
    }
    await expect(within(detail).getByText(/呼び出し元で次のページ/)).toBeVisible()
    detail.scrollTop = detail.scrollHeight
    await expect(detail.scrollTop).toBeGreaterThan(0)
    await expect(detail.scrollWidth).toBe(detail.clientWidth)
    const main = canvas.getByRole('main')
    await expect(main.scrollWidth).toBe(main.clientWidth)
    await expect(canvas.getByRole('heading', { name: /hayatosc\/kodama #152/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'レビュー一覧に戻る' })).toBeVisible()
  }}
/>
