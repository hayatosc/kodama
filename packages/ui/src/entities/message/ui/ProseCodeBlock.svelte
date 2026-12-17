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
    language: string
    preId?: string | undefined
    codeId?: string | undefined
  } = $props()

  const fallbackId = $props.id()
  const copyTarget = $derived(preId ?? fallbackId)
</script>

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
