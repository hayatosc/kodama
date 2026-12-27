<script lang="ts">
  import X from '@lucide/svelte/icons/x'
  import { MediaQuery } from 'svelte/reactivity'
  import { Drawer as DrawerPrimitive } from 'vaul-svelte'
  import { buttonVariants } from '../button/index.js'
  import DrawerContent from './DrawerContent.svelte'
  import type { Snippet } from 'svelte'

  let {
    open = $bindable(false),
    label,
    children,
  }: {
    open?: boolean
    label: string
    children: Snippet<[sheet: boolean, close?: Snippet]>
  } = $props()

  const wide = new MediaQuery('(width >= 80rem)', true)
  const phone = new MediaQuery('(width < 64rem)', false)
</script>

{#snippet close()}
  <DrawerPrimitive.Close
    aria-label="閉じる"
    class={buttonVariants({
      variant: 'ghost',
      size: 'icon-sm',
      class: 'rounded-full text-muted-foreground',
    })}
  >
    <X aria-hidden="true" strokeWidth={1.75} />
  </DrawerPrimitive.Close>
{/snippet}

{#if wide.current}
  {@render children(false)}
{:else}
  <DrawerPrimitive.Root bind:open direction={phone.current ? 'bottom' : 'right'} autoFocus>
    <DrawerContent class={phone.current ? undefined : 'w-panel'}>
      <DrawerPrimitive.Title class="sr-only">{label}</DrawerPrimitive.Title>
      {@render children(phone.current, close)}
    </DrawerContent>
  </DrawerPrimitive.Root>
{/if}
