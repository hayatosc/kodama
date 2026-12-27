<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { useClampedText } from '#shared/lib/clamped-text.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { ExpandButton } from '#shared/ui/button/index.js'

  let { text }: { text: string } = $props()
  const id = $props.id()
  const CLAMPED_LINES = 12
  const body = useClampedText(untrack(() => text.trimEnd().split('\n').length > CLAMPED_LINES))
  let content: HTMLElement | undefined

  async function resize(expanded: boolean): Promise<void> {
    body.expanded = expanded
    if (expanded) return
    await tick()
    content?.scrollIntoView({ block: 'nearest' })
  }
</script>

<span class="block whitespace-normal">
  <span
    {id}
    bind:this={content}
    class={cn(
      'block whitespace-pre-wrap',
      !body.expanded && 'max-h-[12lh] overflow-hidden',
      !body.expanded && body.clipped && 'mask-b-from-75%',
    )}
    {@attach body.measure}
  >
    {text}
  </span>
  {#if body.clipped}
    <ExpandButton
      bind:expanded={() => body.expanded, (expanded) => void resize(expanded)}
      class="mx-auto flex text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
      controls={id}
      expandLabel="全文を表示"
      collapseLabel="本文を折りたたむ"
    />
  {/if}
</span>
