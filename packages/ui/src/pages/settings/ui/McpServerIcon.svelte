<script lang="ts">
  import { isSafeMcpIconDataUrl, mcpServerInitials, mcpServerRingClass } from '#shared/lib/mcp.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Avatar from '#shared/ui/avatar/index.js'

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
  const initials = $derived(mcpServerInitials(name, endpoint))
</script>

<!-- MCP server visual badge: verified raster serverInfo.icons or high-contrast deterministic monogram. -->
<Avatar.Root class={cn('rounded-lg border-2 bg-muted', sizeClass, ringClass)}>
  {#if safeSrc}
    <Avatar.Image src={safeSrc} alt={decorative ? '' : name} class="bg-card object-contain p-1" />
  {/if}
  <Avatar.Fallback class="bg-muted text-xs font-semibold text-foreground">
    {initials}
  </Avatar.Fallback>
</Avatar.Root>
