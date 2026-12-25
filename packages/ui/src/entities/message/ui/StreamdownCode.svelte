<script lang="ts">
  import { watch } from '#shared/lib/effects/index.js'
  import { highlight, styleOf, type Highlighted } from '#shared/lib/streamdown/highlight.js'
  import ProseCodeBlock from './ProseCodeBlock.svelte'
  import type { CodeBlock } from '#shared/lib/streamdown/hast.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    code,
    language,
    preId,
    codeId,
    incomplete = false,
  }: CodeBlock & {
    incomplete?: boolean
  } = $props()

  let near = $state(false)
  const watchNear: Attachment<HTMLElement> = (figure) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        near = true
        observer.disconnect()
      },
      { scrollMargin: '100%' },
    )
    observer.observe(figure)
    return () => observer.disconnect()
  }

  let shown = $state.raw<{ code: string; result: Highlighted }>()

  const runs = $derived.by(() => {
    if (!shown || !code.startsWith(shown.code)) return [{ content: code, style: '' }]
    const lines = shown.result.tokens.map((line) =>
      line.map((token) => ({ content: token.content, style: styleOf(token) })),
    )
    const highlighted = lines.flatMap((line, index) =>
      index === 0 ? line : [{ content: '\n', style: '' }, ...line],
    )
    return [...highlighted, { content: code.slice(shown.code.length), style: '' }]
  })

  watch(
    () => (near ? { code, language, incomplete } : undefined),
    (request) => {
      if (!request) return
      let current = true
      highlight(request, (result) => {
        if (current) shown = { code: request.code, result }
      })
      return () => {
        current = false
      }
    },
  )
</script>

<ProseCodeBlock
  {preId}
  {codeId}
  language={language || 'text'}
  data-incomplete={incomplete || undefined}
  {@attach watchNear}
>
  {#each runs as run, index (index)}<span style={run.style || undefined}>{run.content}</span>{/each}
</ProseCodeBlock>
