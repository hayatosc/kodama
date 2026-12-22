<script lang="ts">
  import KeyRound from '@lucide/svelte/icons/key-round'
  import { cn } from '#shared/lib/utils.js'
  import { providerIcon } from '../model/provider-icons.js'

  let {
    provider,
    size = 'md',
    class: className,
  }: {
    provider: string
    size?: 'sm' | 'md'
    class?: string
  } = $props()

  const icon = $derived(providerIcon(provider))
  const glyphClass = $derived(size === 'sm' ? 'size-4' : 'size-5')
</script>

{#if size === 'md'}
  <span
    class={cn(
      'grid size-10 shrink-0 place-items-center rounded-lg bg-background text-foreground',
      className,
    )}
    aria-hidden="true"
  >
    {#if icon?.kind === 'color'}
      <img src={icon.src} alt="" class={cn(glyphClass, 'object-contain')} />
    {:else if icon?.kind === 'mask'}
      <span
        class={cn(glyphClass, 'block bg-current mask-contain mask-center mask-no-repeat')}
        style:mask-image={`url("${icon.src}")`}
        style:-webkit-mask-image={`url("${icon.src}")`}
      ></span>
    {:else}
      <KeyRound class={cn(glyphClass, 'text-muted-foreground')} />
    {/if}
  </span>
{:else if icon?.kind === 'color'}
  <img
    src={icon.src}
    alt=""
    aria-hidden="true"
    class={cn(glyphClass, 'shrink-0 object-contain', className)}
  />
{:else if icon?.kind === 'mask'}
  <span
    aria-hidden="true"
    class={cn(
      glyphClass,
      'inline-block shrink-0 bg-current mask-contain mask-center mask-no-repeat',
      className,
    )}
    style:mask-image={`url("${icon.src}")`}
    style:-webkit-mask-image={`url("${icon.src}")`}
  ></span>
{:else}
  <KeyRound
    class={cn(glyphClass, 'shrink-0 text-muted-foreground', className)}
    aria-hidden="true"
  />
{/if}
