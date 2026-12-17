<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { settingsRow } from './row.js'

  let {
    label,
    hint,
    value,
    mono = true,
    valueClass,
    class: className,
  }: {
    label: string
    hint?: string
    value: string
    mono?: boolean
    valueClass?: string
    class?: string
  } = $props()
</script>

<div data-slot="settings-row" class={cn(settingsRow, className)}>
  <span class="flex min-w-0 flex-col py-2">
    <span>{label}</span>
    {#if hint}<span class="text-xs text-muted-foreground">{hint}</span>{/if}
  </span>
  <span class={cn('pe-2 text-sm text-muted-foreground', mono && 'font-mono', valueClass)}>
    {value}
  </span>
</div>
