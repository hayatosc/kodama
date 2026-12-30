<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import type { Snippet } from 'svelte'

  let {
    label,
    detail,
    children,
  }: {
    label: string
    detail?: string
    children: Snippet
  } = $props()
</script>

<label
  class={cn(
    'flex min-h-10 min-w-0 gap-2.5 rounded-lg px-2.5 py-2 text-sm pointer-coarse:min-h-11',
    'has-checked:bg-live-soft has-checked:hover:bg-live-soft has-enabled:cursor-pointer has-enabled:hover:bg-muted/60 has-disabled:cursor-not-allowed',
    detail ? 'items-start' : 'items-center',
  )}
>
  {@render children()}
  <span class="min-w-0 wrap-anywhere">
    <span class="font-semibold">{label}</span>
    {#if detail}
      <span class="mt-0.5 block text-pretty whitespace-pre-wrap text-muted-foreground">
        {detail}
      </span>
    {/if}
  </span>
</label>
