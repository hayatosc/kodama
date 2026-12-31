<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, spyOn, userEvent, waitFor, within } from 'storybook/test'
  import ArtifactDialog from './ArtifactDialog.svelte'

  const { Story } = defineMeta({ title: 'Kodama/Artifact preview', component: ArtifactDialog })

  async function openPreview({ canvasElement }: { canvasElement: HTMLElement }) {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    await canvas.findByRole('dialog')
  }
  const file = {
    artifactId: '01915945-42bc-7579-a70c-566f8273dabe',
    filename: '月次レポート.html',
    mediaType: 'text/html',
    size: 1024,
    createdAt: 0,
    expiresAt: 4102444800000,
  }
  const agentId = '01915945-42bc-7579-a70c-566f8273dabb'
  const html =
    '<style>body { padding: 2rem; font-family: sans-serif; } h1 { color: teal; }</style><h1>月次レポート</h1><p>今月の売上は前月比で12%増加しました。</p>'
</script>

<Story
  name="HTML"
  play={openPreview}
  args={{ agentId, file, load: async () => new TextEncoder().encode(html) }}
/>
<Story
  name="HTML source"
  args={{ agentId, file, load: async () => new TextEncoder().encode(html) }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const trigger = canvas.getByRole('button', { name: /プレビュー/ })
    await userEvent.click(trigger)
    const dialog = within(await canvas.findByRole('dialog'))
    await userEvent.click(await dialog.findByRole('button', { name: 'コード' }))
    await expect(dialog.getByText(html)).toBeVisible()
  }}
/>
<Story
  name="Markdown"
  play={openPreview}
  args={{
    agentId,
    file: { ...file, filename: '調査結果.md', mediaType: 'text/markdown' },
    load: async () =>
      new TextEncoder().encode('# 調査結果\n\n概要と今後の課題\n\n- 調査対象\n- 分析結果'),
  }}
/>
<Story
  name="SVG"
  args={{
    agentId,
    file: { ...file, filename: '売上.svg', mediaType: 'image/svg+xml' },
    load: async () =>
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60" viewBox="0 0 80 60"><rect width="80" height="60" fill="teal"/></svg>',
      ),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    const image = await dialog.findByRole('img')
    await waitFor(() => expect(image).toHaveProperty('naturalWidth', 80))
    const { promise: saved, resolve } = Promise.withResolvers<{ name: string; blob: Blob }>()
    const createUrl = spyOn(URL, 'createObjectURL')
    const click = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      const blob = createUrl.mock.lastCall?.[0]
      if (blob instanceof Blob) resolve({ name: this.download, blob })
    })
    await userEvent.click(dialog.getByRole('button', { name: 'PNGで保存' }))
    const { name, blob } = await saved
    click.mockRestore()
    createUrl.mockRestore()
    await expect(name).toBe('売上.png')
    const png = await createImageBitmap(blob)
    await expect([png.width, png.height]).toEqual([2048, 1536])
  }}
/>
<Story
  name="Workbook"
  args={{
    agentId,
    file: { ...file, filename: '経費まとめ.xlsx', mediaType: 'application/octet-stream' },
    load: async () => new Uint8Array([1]),
    previewOffice: async () => ({
      kind: 'workbook',
      complete: true,
      sections: [
        {
          title: '経費明細',
          hidden: false,
          charts: ['担当別の合計'],
          rows: [
            ['日付', '担当', '項目', '金額', '割合', '備考'],
            ['2026-12-01', '佐藤', '交通費', '¥1,240', '17.6%', '往復'],
            ['2026-12-03', '鈴木', '会議費', '¥5,800', '82.4%', '0901234567'],
            ['', '', '合計', '¥7,040', '100.0%'],
          ],
          rowNumbers: [1, 2, 3, 1048576],
          comments: [{ author: '三輪', on: 'C2', text: '税抜の金額ですか', resolved: false }],
        },
        {
          title: '担当別集計',
          hidden: true,
          rows: [
            ['担当', '合計（円）'],
            ['佐藤', '=SUMIF(経費明細!B$2:B$7,A2,経費明細!D$2:D$7)'],
          ],
          rowNumbers: [1, 2],
        },
      ],
    }),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    await expect(await dialog.findByRole('table', { name: '経費明細' })).toHaveTextContent('会議費')
    const sheet = within(dialog.getByRole('table', { name: '経費明細' }))
    await expect(sheet.getByRole('columnheader', { name: 'D' })).toBeVisible()
    await expect(sheet.getByRole('row', { name: /^1048576 / })).toHaveTextContent('¥7,040')
    for (const cell of ['金額', '¥1,240', '82.4%'])
      await expect(sheet.getByRole('cell', { name: cell })).toHaveStyle({ textAlign: 'end' })
    for (const cell of ['交通費', '0901234567'])
      await expect(sheet.getByRole('cell', { name: cell })).not.toHaveStyle({ textAlign: 'end' })
    await expect(dialog.getByText(/^グラフ「担当別の合計」は/)).toBeVisible()
    await expect(dialog.getByText('三輪：「C2」について')).toBeVisible()
    await userEvent.click(dialog.getByRole('tab', { name: '担当別集計（非表示）' }))
    await expect(await dialog.findByRole('table', { name: '担当別集計' })).toBeVisible()
    await expect(dialog.queryByRole('table', { name: '経費明細' })).toBeNull()
    await expect(dialog.getByRole('button', { name: 'ダウンロード' })).toBeVisible()
  }}
/>
<Story
  name="Reviewed document"
  args={{
    agentId,
    file: { ...file, filename: '業務委託契約書.docx', mediaType: 'application/octet-stream' },
    load: async () => new Uint8Array([1]),
    previewOffice: async () => ({
      kind: 'document',
      complete: true,
      sections: [
        {
          blocks: [
            { heading: 1, text: '業務委託契約書' },
            { heading: 2, text: '第2条 委託料' },
            '委託料は月額280,000円とし、翌々月10日までに支払う。',
            { label: '(1)', depth: 1, text: '振込手数料は、委託者の負担とする。' },
          ],
          footnotes: '消費税は別途とする。',
          comments: [
            { author: '三輪', on: '翌々月10日', text: '支払日を確認しました', resolved: true },
            {
              author: 'Aleksandra Wiśniewska-Kowalczyk',
              text: '全体に問題ありません。https://intranet.example.com/legal/contracts/2026/outsourcing-agreement-final-v12',
              resolved: false,
            },
          ],
          changes: [
            { author: 'Kodama', kind: 'deleted', text: '翌月末日' },
            { author: 'Kodama', kind: 'inserted', text: '翌々月10日' },
          ],
        },
      ],
    }),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    const comments = await dialog.findByRole('heading', { name: 'コメント（2件）' })
    await waitFor(() => expect(comments).toBeVisible())
    await expect(dialog.getByRole('heading', { name: '第2条 委託料', level: 4 })).toBeVisible()
    await expect(dialog.getByText('翌月末日').tagName).toBe('DEL')
  }}
/>
<Story
  name="Slides"
  args={{
    agentId,
    file: { ...file, filename: '年末年始休業.pptx', mediaType: 'application/octet-stream' },
    load: async () => new Uint8Array([1]),
    previewOffice: async () => ({
      kind: 'slides',
      complete: true,
      sections: [
        { title: '1', hidden: false, blocks: ['年末年始休業のお知らせ'], notes: '冒頭で挨拶' },
        { title: '2', hidden: false, blocks: ['再開日と対応について\n1月6日（水）'] },
      ],
    }),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    await expect(await dialog.findByRole('heading', { name: 'スライド 2' })).toBeVisible()
    await expect(dialog.getByText(/冒頭で挨拶/)).toBeVisible()
  }}
/>
<Story
  name="Unreadable Office file"
  args={{
    agentId,
    file: { ...file, filename: '保護された資料.docx', mediaType: 'application/octet-stream' },
    load: async () => new Uint8Array([1]),
    previewOffice: async () => null,
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    await expect(await dialog.findByText('このファイルの中身は表示できません')).toBeVisible()
  }}
/>
<Story name="Unavailable" play={openPreview} args={{ agentId, file, load: async () => null }} />
<Story name="Expired" args={{ agentId, file: { ...file, expiresAt: 1 }, load: async () => null }} />
<Story
  name="Text"
  args={{
    agentId,
    file: {
      ...file,
      filename: '2026年度下半期_全国支店別売上集計_確認依頼反映済み_最終版_v12.json',
      mediaType: 'application/json',
      expiresAt: Date.now() + 2.5 * 86_400_000,
    },
    load: async () =>
      new TextEncoder().encode(
        JSON.stringify({ 支店: '札幌', url: `https://example.com/${'a'.repeat(400)}` }, null, 2),
      ),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('あと3日で削除されます')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    const text = (await dialog.findByText(/札幌/)).closest('pre')
    await expect(text?.scrollWidth).toBe(text?.clientWidth)
    await expect(dialog.queryByRole('button', { name: 'コード' })).toBeNull()
  }}
/>
<Story
  name="CSV header stays visible"
  args={{
    agentId,
    file: { ...file, filename: '売上.csv', mediaType: 'text/csv' },
    load: async () =>
      new TextEncoder().encode(
        `支店,売上\n${Array.from({ length: 120 }, (_, i) => `支店${i},${i * 1284}`).join('\n')}`,
      ),
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /プレビュー/ }))
    const dialog = within(await canvas.findByRole('dialog'))
    const header = await dialog.findByRole('cell', { name: '支店' })
    dialog.getByRole('cell', { name: '支店119' }).scrollIntoView()
    const scroller = header.closest('table')?.parentElement
    await waitFor(() =>
      expect(
        Math.abs(header.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0)),
      ).toBeLessThan(2),
    )
  }}
/>
