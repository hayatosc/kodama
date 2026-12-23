<script lang="ts">
  import {
    getDocument,
    GlobalWorkerOptions,
    type PDFDocumentProxy,
    type PDFPageProxy,
    type RenderTask,
  } from 'pdfjs-dist'
  import rendererUrl from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
  import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'

  const resources = import.meta.glob<string>(
    [
      '/node_modules/pdfjs-dist/cmaps/*.bcmap',
      '/node_modules/pdfjs-dist/standard_fonts/*.{ttf,pfb}',
    ],
    { eager: true, query: '?url&no-inline', import: 'default' },
  )
  class PdfResources {
    async fetch({ kind, filename }: { kind: string; filename: string }) {
      const folder = kind === 'cMapUrl' ? 'cmaps' : 'standard_fonts'
      const url = resources[`/node_modules/pdfjs-dist/${folder}/${filename}`]
      if (!url) throw new Error('Unknown PDF resource')
      const response = await fetch(url)
      if (!response.ok) throw new Error('PDF resource unavailable')
      return new Uint8Array(await response.arrayBuffer())
    }
  }
  const pageLimit = 500
  let { bytes, zoom }: { bytes: Uint8Array; zoom: number } = $props()
  let pdf = $state.raw<PDFDocumentProxy>()
  let failure = $state('')
  let viewport: HTMLDivElement
  let ratio = $state(1 / Math.SQRT2)

  function load(node: HTMLDivElement) {
    viewport = node
    GlobalWorkerOptions.workerSrc = workerUrl
    GlobalWorkerOptions.rendererSrc = rendererUrl
    const task = getDocument({
      data: bytes.slice(),
      useWorkerFetch: false,
      useSystemFonts: false,
      BinaryDataFactory: PdfResources,
      useWasm: false,
      maxImageSize: 16_000_000,
    })
    let disposed = false
    void task.promise
      .then(async (doc) => {
        if (disposed) return
        if (doc.numPages > pageLimit) {
          failure = `${pageLimit}ページを超えるPDFはダウンロードしてご覧ください`
          return
        }
        const first = await doc.getPage(1)
        if (disposed) return
        const size = first.getViewport({ scale: 1 })
        ratio = size.width / size.height
        pdf = doc
      })
      .catch((error: unknown) => {
        if (!disposed)
          failure =
            error instanceof Error && error.name === 'PasswordException'
              ? 'パスワード付きPDFはプレビューできません'
              : 'PDFを表示できませんでした'
      })
    return () => {
      disposed = true
      void task.destroy()
    }
  }

  function renderPage(doc: PDFDocumentProxy, number: number) {
    return (node: HTMLDivElement) => {
      let rendered: PDFPageProxy | undefined
      let pending: RenderTask | undefined
      let revision = 0
      let visible = false
      let width = 0
      let frame = 0
      function clear() {
        cancelAnimationFrame(frame)
        revision++
        pending?.cancel()
        pending = undefined
        rendered?.cleanup()
        rendered = undefined
        node.replaceChildren()
      }
      async function draw() {
        clear()
        if (!visible || width <= 0) return
        const current = revision
        try {
          const page = await doc.getPage(number)
          if (current !== revision) return
          rendered = page
          const size = page.getViewport({ scale: 1 })
          node.style.aspectRatio = `${size.width} / ${size.height}`
          const scale = Math.min(
            (width * devicePixelRatio) / size.width,
            Math.sqrt(4_000_000 / (size.width * size.height)),
            8192 / Math.max(size.width, size.height),
          )
          const view = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          canvas.width = Math.ceil(view.width)
          canvas.height = Math.ceil(view.height)
          canvas.className = 'absolute inset-0 size-full'
          node.replaceChildren(canvas)
          pending = page.render({ canvas, viewport: view })
          await pending.promise
          if (current === revision) pending = undefined
        } catch {
          if (current === revision) node.textContent = `${number}ページを表示できませんでした`
        }
      }
      const resize = new ResizeObserver(([entry]) => {
        if (!entry || width === entry.contentRect.width) return
        width = entry.contentRect.width
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => void draw())
      })
      const observer = new IntersectionObserver(
        ([entry]) => {
          visible = entry?.isIntersecting ?? false
          if (visible) resize.observe(node)
          else {
            resize.disconnect()
            width = 0
            clear()
          }
        },
        { root: viewport, rootMargin: '400px 0px' },
      )
      observer.observe(node)
      return () => {
        observer.disconnect()
        resize.disconnect()
        clear()
      }
    }
  }
</script>

<div
  {@attach load}
  {@attach focusableWhileScrolling}
  class="min-h-0 flex-1 overflow-auto bg-muted p-2 md:p-5"
  role="region"
  aria-label="PDF"
>
  {#if failure}
    <p role="alert" class="m-auto">{failure}</p>
  {:else if pdf}
    <div
      class="mx-auto flex flex-col gap-4"
      style:width={`${zoom * 100}%`}
      style:max-width={`${zoom * 900}px`}
    >
      {#each { length: pdf.numPages } as _, index (index)}
        <div
          role="img"
          aria-label={`${index + 1} / ${pdf.numPages} ページ`}
          class="relative w-full bg-white text-black shadow-sm"
          style:aspect-ratio={ratio}
          {@attach renderPage(pdf, index + 1)}
        ></div>
      {/each}
    </div>
  {:else}
    <p role="status" class="m-auto">PDFを読み込んでいます…</p>
  {/if}
</div>
