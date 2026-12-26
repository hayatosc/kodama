<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '../badge/index.js'
  import { Switch } from '../switch/index.js'
  import type { Snippet } from 'svelte'

  let {
    label,
    hint,
    badge,
    checked = $bindable(false),
    disabled = false,
    children,
  }: {
    label: string
    hint?: string
    badge?: string
    checked?: boolean
    disabled?: boolean
    children?: Snippet
  } = $props()

  const id = $props.id()
</script>

<div data-slot="settings-switch-row" class="border-t first:border-t-0">
  <label
    class={cn(
      'mx-1 flex min-h-11 items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors',
      !disabled && 'cursor-pointer hover:bg-accent',
    )}
  >
    <span class="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
      <span id={`${id}-label`}>{label}</span>
      {#if hint}
        <span id={`${id}-hint`} class="text-xs text-muted-foreground">{hint}</span>
      {/if}
    </span>
    {#if badge}
      <Badge id={`${id}-badge`} class="shrink-0">{badge}</Badge>
    {/if}
    <Switch
      bind:checked
      {disabled}
      aria-labelledby={`${id}-label`}
      aria-describedby={
        [hint && `${id}-hint`, badge && `${id}-badge`].filter(Boolean).join(' ') || undefined
      }
    />
  </label>
  {#if children && checked}
    <div class="mx-2 mb-1 rounded-lg bg-muted/60 empty:hidden">
      {@render children()}
    </div>
  {/if}
</div>
