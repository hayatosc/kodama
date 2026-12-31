<script lang="ts">
  import CircleAlertIcon from '@lucide/svelte/icons/circle-alert'
  import CircleCheckIcon from '@lucide/svelte/icons/circle-check'
  import XIcon from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { dismissToast, listToasts, rehostToasts, type Toast } from './state.svelte.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    label = '通知',
    closeLabel = '通知を閉じる',
    class: className,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLElement>, 'popover' | 'children'>> & {
    label?: string
    closeLabel?: string
  } = $props()

  const shown = $derived(listToasts().filter((item) => item.host !== null && item.host === ref))

  const syncPopover: Attachment<HTMLElement> = (element) => {
    const hasToasts = shown.length > 0
    if (!element.isConnected) return
    if (!hasToasts) {
      if (element.matches(':popover-open')) element.hidePopover()
      return
    }
    const open = (): void => {
      if (element.isConnected && !element.matches(':popover-open')) element.showPopover()
    }
    let frame: number | undefined
    try {
      open()
    } catch {
      frame = requestAnimationFrame(() => {
        frame = undefined
        try {
          open()
        } catch {}
      })
    }
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }

  const releaseOnDialogClose: Attachment<HTMLElement> = () => {
    const onClose = (event: Event): void => {
      if (event.target instanceof HTMLDialogElement) rehostToasts()
    }
    return on(document, 'close', onClose, { capture: true })
  }

  function autoDismiss(item: Toast): Attachment<HTMLLIElement> {
    return (element) => {
      const duration = item.duration
      if (duration === undefined) return
      let timer: ReturnType<typeof setTimeout> | undefined
      const start = (): void => {
        clearTimeout(timer)
        if (element.matches(':focus-within, :hover')) return
        timer = setTimeout(() => dismissToast(item.id), duration)
      }
      const pause = (): void => clearTimeout(timer)
      start()
      const stops = [
        on(element, 'focusin', pause),
        on(element, 'pointerenter', pause),
        on(element, 'focusout', start),
        on(element, 'pointerleave', start),
      ]
      return () => {
        clearTimeout(timer)
        for (const stop of stops) stop()
      }
    }
  }

  async function close(item: Toast, element: HTMLElement | null): Promise<void> {
    const hadFocus = element?.contains(document.activeElement) ?? false
    const others = shown.filter((other) => other.id !== item.id && !other.closing)
    const index = shown.indexOf(item)
    const next = others.find((other) => shown.indexOf(other) > index) ?? others.at(-1)
    dismissToast(item.id)
    if (!hadFocus) return
    await tick()
    const target = next
      ? document.querySelector<HTMLElement>(`#${next.id} [data-slot='toast-close']`)
      : item.origin
    if (target instanceof HTMLElement && target.isConnected) target.focus()
  }

  function act(item: Toast, element: HTMLElement | null): void {
    item.action?.onclick()
    close(item, element).catch(() => undefined)
  }

  const toastItem = cn(
    'pointer-events-auto flex items-start gap-3 popover-surface p-4',
    'transition-opacity duration-150 starting:opacity-0',
    'motion-safe:transition-[opacity,translate] motion-safe:starting:translate-y-2',
  )
</script>

<section
  bind:this={ref}
  popover="manual"
  aria-label={label}
  data-slot="toaster"
  class={cn(
    'inset-auto right-(--safe-right) bottom-[calc(var(--safe-bottom)+4.5rem)] m-0 max-h-[calc(var(--safe-height)-4.5rem)] w-full max-w-(--safe-width) overflow-y-auto border-0 bg-transparent p-4',
    'sm:w-96',
    className,
  )}
  {@attach syncPopover}
  {@attach releaseOnDialogClose}
  {...restProps}
>
  <ol class="flex flex-col gap-2">
    {#each shown as item (item.id)}
      <li
        id={item.id}
        data-slot="toast"
        data-variant={item.variant}
        inert={item.closing}
        class={cn(toastItem, item.closing && 'opacity-0 motion-safe:translate-x-4')}
        {@attach autoDismiss(item)}
      >
        {#if item.variant === 'success'}
          <CircleCheckIcon class="mt-0.5 size-4 shrink-0 text-live" aria-hidden="true" />
        {:else if item.variant === 'destructive'}
          <CircleAlertIcon class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        {/if}
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <p class="text-sm font-semibold">{item.title}</p>
          {#if item.description}
            <p class="text-sm text-muted-foreground">{item.description}</p>
          {/if}
          {#if item.action}
            <Button
              variant="secondary"
              size="sm"
              class="mt-2 self-start"
              onclick={(event) => act(item, event.currentTarget.closest('li'))}
            >
              {item.action.label}
            </Button>
          {/if}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          data-slot="toast-close"
          aria-label={closeLabel}
          class="-me-1 -mt-1"
          onclick={(event) => {
            close(item, event.currentTarget.closest('li')).catch(() => undefined)
          }}
        >
          <XIcon strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </li>
    {/each}
  </ol>
</section>
