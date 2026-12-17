<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getAvatarState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLImgAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    alt,
    ...restProps
  }: WithElementRef<HTMLImgAttributes, HTMLImageElement> & {
    alt: string
  } = $props()

  const avatar = getAvatarState()
  avatar.hasImage = true
  const register: Attachment = () => {
    avatar.hasImage = true
    return () => {
      avatar.hasImage = false
    }
  }
</script>

<img
  bind:this={ref}
  data-slot="avatar-image"
  {alt}
  class={cn(
    'absolute inset-0 size-full object-cover',
    avatar.status !== 'loaded' && 'opacity-0',
    className,
  )}
  onload={() => (avatar.status = 'loaded')}
  onerror={() => (avatar.status = 'error')}
  {@attach register}
  {...restProps}
/>
