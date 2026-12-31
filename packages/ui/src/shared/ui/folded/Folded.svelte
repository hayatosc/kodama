<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { useClampedText } from '#shared/lib/clamped-text.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { ExpandButton } from '#shared/ui/button/index.js'
  import type { Snippet } from 'svelte'

  let {
    expected = false,
    class: className,
    buttonClass,
    children,
  }: {
    /** Whether the content is likely to be cut, before it can be measured. */
    expected?: boolean
    class?: string
    buttonClass?: string
    children: Snippet
  } = $props()

  const id = $props.id()
  const body = useClampedText(untrack(() => expected))
  let content: HTMLElement | undefined

  async function resize(expanded: boolean): Promise<void> {
    body.expanded = expanded
    if (expanded) return
    await tick()
    content?.scrollIntoView({ block: 'nearest' })
  }
</script>

<div
  {id}
  bind:this={content}
  class={cn(
    className,
    body.expanded ? 'max-h-none' : 'overflow-hidden',
    !body.expanded && body.clipped && 'mask-b-from-75%',
  )}
  {@attach body.measure}
>
  {@render children()}
</div>
{#if body.clipped}
  <ExpandButton
    bind:expanded={() => body.expanded, (expanded) => void resize(expanded)}
    class={cn('mx-auto flex', buttonClass)}
    controls={id}
    expandLabel="全文を表示"
    collapseLabel="本文を折りたたむ"
  />
{/if}
