<script lang="ts">
  import {
    findMcpPreset,
    isSafeMcpIconDataUrl,
    mcpServerInitials,
    mcpServerRingClass,
  } from '#shared/lib/mcp.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Avatar from '#shared/ui/avatar/index.js'
  import ProviderIcon from './ProviderIcon.svelte'

  let {
    name,
    endpoint,
    iconDataUrl = null,
    size = 'md',
    decorative = false,
  }: {
    name: string
    endpoint: string
    iconDataUrl?: string | null
    size?: 'sm' | 'md' | 'lg'
    decorative?: boolean
  } = $props()

  const sizeClass = $derived(
    size === 'sm' ? 'size-7' : size === 'lg' ? 'size-11 text-sm' : 'size-9',
  )
  const safeSrc = $derived(isSafeMcpIconDataUrl(iconDataUrl) ? iconDataUrl : undefined)
  const ringClass = $derived(mcpServerRingClass(endpoint || name))
  const preset = $derived(findMcpPreset(endpoint))
  const initials = $derived(mcpServerInitials(name, endpoint))
</script>

<Avatar.Root
  aria-hidden={decorative || undefined}
  class={cn('rounded-lg border-2 bg-muted', sizeClass, ringClass)}
>
  {#if safeSrc}
    <Avatar.Image src={safeSrc} alt={decorative ? '' : name} class="bg-card object-contain p-1" />
  {/if}
  <Avatar.Fallback class="bg-muted text-xs font-semibold text-foreground">
    {#if preset}
      <ProviderIcon provider={preset.icon} size="sm" class={size === 'sm' ? undefined : 'size-5'} />
      {#if !decorative}<span class="sr-only">{name}</span>{/if}
    {:else}
      {initials}
    {/if}
  </Avatar.Fallback>
</Avatar.Root>
