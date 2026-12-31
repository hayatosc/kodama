<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, within } from 'storybook/test'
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
    const dialogElement = await canvas.findByRole('dialog')
    const dialog = within(dialogElement)
    let image: HTMLImageElement | undefined
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const detach = () => {
        image?.removeEventListener('load', onLoad)
        image?.removeEventListener('error', onError)
      }
      const cleanup = () => {
        observer.disconnect()
        detach()
      }
      const fail = (message: string) => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(message))
      }
      const succeed = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve()
      }
      const check = () => {
        if (settled) return
        const alert = dialog.queryByRole('alert')
        if (alert !== null) {
          fail(alert.textContent ?? 'Image preview failed')
          return
        }
        const current = dialog.queryByRole('img')
        if (!(current instanceof HTMLImageElement)) {
          detach()
          image = undefined
          return
        }
        if (current !== image) {
          detach()
          image = current
          image.addEventListener('load', onLoad)
          image.addEventListener('error', onError)
        }
        const src = image.getAttribute('src')
        if (src === null) return
        if (!/^(?:blob:|data:image\/svg\+xml)/u.test(src)) {
          fail('Expected a rendered SVG source')
          return
        }
        if (!image.complete) return
        if (image.naturalWidth !== 80) {
          fail('Expected a decoded 80px SVG')
          return
        }
        succeed()
      }
      const onLoad = () => check()
      const onError = () => fail(dialog.queryByRole('alert')?.textContent ?? 'Image load failed')
      const observer = new MutationObserver(() => check())
      observer.observe(dialogElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      })
      check()
    })
    if (image === undefined) throw new Error('Expected an image element')
    await image.decode()
    expect(image.naturalWidth).toBe(80)
    const source = image.getAttribute('src')
    if (source === null) throw new Error('Expected an SVG source')
    if (source.startsWith('blob:')) {
      const blob = await (await fetch(source)).blob()
      expect(blob.size).toBeGreaterThan(0)
      expect(blob.type).toMatch(/^image\//u)
    }
  }}
/>
<Story name="Unavailable" play={openPreview} args={{ agentId, file, load: async () => null }} />
<Story name="Expired" args={{ agentId, file: { ...file, expiresAt: 1 }, load: async () => null }} />
