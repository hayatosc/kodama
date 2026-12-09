<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import CopyButton from './CopyButton.svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    language,
    preId,
    codeId,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> & {
    /** The fence's language, shown in the bar above the code. */
    language: string
    /** Sanitized fragment targets on the original pre and code. */
    preId?: string | undefined
    codeId?: string | undefined
  } = $props()

  const fallbackId = $props.id()
  const copyTarget = $derived(preId ?? fallbackId)
</script>

<!--
  A fenced code block in a reply: a bar with the language and a copy button above the code. The
  code is the children, plain or with highlighted spans (live keywords, running strings,
  destructive numbers, muted-foreground comments, the same colors as ToolCall); Streamdown fills
  it with Shiki's tokens. Long lines wrap.
-->
<figure
  bind:this={ref}
  data-slot="prose-code-block"
  class={cn('overflow-hidden rounded-lg border bg-card', className)}
  {...restProps}
>
  <figcaption
    class="mono-xs flex h-8 items-center justify-between border-b ps-3 pe-1.5 text-muted-foreground"
  >
    {language}
    <CopyButton for={copyTarget} what={`${language} のコード`} />
  </figcaption>
  <pre id={copyTarget} class="mono-sm m-0 px-3 py-2.5 wrap-anywhere whitespace-pre-wrap"><code
      id={codeId}>{@render children?.()}</code
    ></pre>
</figure>
