<script lang="ts">
  import { watch } from '#shared/lib/effects/index.js'
  import { highlight, styleOf, type Highlighted } from '#shared/lib/streamdown/highlight.js'
  import ProseCodeBlock from './ProseCodeBlock.svelte'
  import type { CodeBlock } from '#shared/lib/streamdown/hast.js'

  let {
    code,
    language,
    preId,
    codeId,
    incomplete = false,
  }: CodeBlock & {
    /** The fence has not closed yet, so more code is coming. */
    incomplete?: boolean
  } = $props()

  /** The last highlighted text and its tokens. */
  let shown = $state<{ code: string; result: Highlighted }>()

  /**
   * The code as styled runs of text: the highlighted tokens with a line break between lines, then
   * what arrived since in plain text. Code that no longer starts with the highlighted text is
   * plain. One flat list keeps the template from adding whitespace between lines.
   */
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

  // As Streamdown's highlighted body: the cached result at once, or the last one until Shiki
  // answers. An answer for code since replaced is dropped.
  watch(
    () => ({ code, language, incomplete }),
    (request) => {
      let current = true
      const result = highlight(request, (ready) => {
        if (current) shown = { code: request.code, result: ready }
      })
      if (result) shown = { code: request.code, result }
      return () => {
        current = false
      }
    },
  )
</script>

<!--
  A fenced code block from Streamdown (Streamdown's CodeBlock): ProseCodeBlock holding the code,
  plain at first and in Shiki's colors once its grammar has loaded. While the fence is still open
  it highlights the lines as they arrive, the newest plain until Shiki catches up. Line breaks are
  text, so copying the block keeps its lines.
-->
<ProseCodeBlock
  {preId}
  {codeId}
  language={language || 'text'}
  data-incomplete={incomplete || undefined}
  >{#each runs as run, index (index)}<span style={run.style || undefined}>{run.content}</span
    >{/each}</ProseCodeBlock
>
