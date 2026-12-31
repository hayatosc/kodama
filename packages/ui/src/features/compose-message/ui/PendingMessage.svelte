<script lang="ts">
  import { useClampedText } from '#shared/lib/clamped-text.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { ExpandButton } from '#shared/ui/button/index.js'
  import type { Snippet } from 'svelte'

  let {
    text,
    problem,
    position,
    children,
  }: {
    text: string
    problem?: string | undefined
    position?: number | '割り込み'
    children?: Snippet
  } = $props()
  const id = $props.id()
  const body = useClampedText()
</script>

<li
  class={cn(
    'flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-sm',
    children && '@max-md:not-first:border-t @max-md:not-first:pt-2',
  )}
>
  <div
    class={cn(
      'flex min-w-0 flex-1 gap-1 @max-md:basis-full',
      body.expanded ? 'basis-full items-start' : 'items-center',
      position !== undefined && 'min-h-8',
    )}
  >
    {#if position !== undefined}
      <span class="me-1 shrink-0 font-mono text-xs text-muted-foreground">{position}</span>
    {/if}
    <div class="flex min-w-0 flex-1 flex-col gap-0.5">
      <span
        {id}
        class={cn(
          'wrap-anywhere whitespace-pre-wrap',
          !body.expanded && (position === undefined ? 'line-clamp-2' : 'line-clamp-1'),
        )}
        {@attach body.measure}
      >
        {text}
      </span>
      {#if problem}
        <p role="alert" class="text-xs wrap-anywhere text-destructive">{problem}</p>
      {/if}
    </div>
    {#if body.clipped}
      <ExpandButton
        bind:expanded={body.expanded}
        iconOnly
        class="text-muted-foreground"
        controls={id}
        expandLabel="全文を表示"
        collapseLabel="本文を折りたたむ"
      />
    {/if}
  </div>
  {#if children}
    <div class="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
      {@render children()}
    </div>
  {/if}
</li>
