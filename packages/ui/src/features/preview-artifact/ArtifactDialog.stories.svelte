<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, waitFor, within } from 'storybook/test'
  import ArtifactDialog from './ArtifactDialog.svelte'

  const { Story } = defineMeta({ title: 'Features/Artifact preview', component: ArtifactDialog })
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
    let image: HTMLImageElement | undefined
    let source = ''
    await waitFor(() => {
      const current = dialog.getByRole('img')
      if (!(current instanceof HTMLImageElement)) throw new Error('Expected an image element')
      const src = current.getAttribute('src')
      if (src === null || !/^(?:blob:|data:image\/svg\+xml)/u.test(src)) {
        throw new Error('Expected a rendered SVG source')
      }
      if (!current.complete) throw new Error('Expected a complete image')
      if (current.naturalWidth !== 80) throw new Error('Expected a decoded 80px SVG')
      source = src
      image = current
    })
    if (image === undefined) throw new Error('Expected a decoded image element')
    await image.decode()
    expect(image.naturalWidth).toBe(80)
    if (source.startsWith('blob:')) {
      const blob = await (await fetch(source)).blob()
      expect(blob.size).toBeGreaterThan(0)
      expect(blob.type).toMatch(/^image\//u)
    }
  }}
/>
<Story name="Unavailable" args={{ agentId, file, load: async () => null }} />
<Story name="Expired" args={{ agentId, file: { ...file, expiresAt: 1 }, load: async () => null }} />
