<script lang="ts">
  import XIcon from '@lucide/svelte/icons/x'
  import { flushSync } from 'svelte'
  import { on } from 'svelte/events'
  import { topLayerFadeScale } from '#shared/lib/styles.js'
  import { closeDialog, containTab, supportsTopLayerExit } from '#shared/lib/top-layer.js'
  import { cn, variants, type WithElementRef } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import { getDialogState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLDialogAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    closedby = 'any',
    presentation = 'modal',
    showCloseButton = true,
    closeLabel = '閉じる',
    onclose,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLDialogAttributes, 'open' | 'id' | 'closedby'>, HTMLDialogElement> & {
    closedby?: 'any' | 'closerequest' | 'none'
    presentation?: 'modal' | 'large' | 'page'
    showCloseButton?: boolean
    closeLabel?: string
  } = $props()

  const dialog = getDialogState()

  let opened = false
  const rendered = $derived((opened ||= dialog.open))

  const scrim = cn(
    '[&:modal]:overscroll-contain',
    'backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-transparent backdrop:transition-[background-color,display,overlay] backdrop:transition-discrete backdrop:duration-150',
    'shown:backdrop:bg-black/32 starting:shown:backdrop:bg-transparent',
  )

  const dialogVariants = variants({
    base: 'group/dialog scrollbar-thin flex-col overflow-y-auto text-start open:flex',
    variants: {
      presentation: {
        modal: [
          'gap-6 bg-popover p-6 shadow-lg',
          scrim,
          'safe-inset m-auto max-h-[calc(var(--safe-height)-2rem)] w-dialog max-w-[calc(var(--safe-width)-2rem)] rounded-xl border',
          topLayerFadeScale,
        ],
        large: [
          'bg-popover shadow-lg',
          scrim,
          'safe-inset m-0 size-full max-h-(--safe-height) max-w-(--safe-width) gap-0 overflow-hidden p-0',
          'md:m-auto md:h-180 md:max-h-[calc(var(--safe-height)-4rem)] md:w-6xl md:max-w-[calc(var(--safe-width)-4rem)] md:rounded-xl md:border',
          topLayerFadeScale,
        ],
        page: 'safe-inset m-0 size-full max-h-(--safe-height) max-w-(--safe-width) overflow-hidden bg-background p-0 [&:modal]:overscroll-contain',
      },
    },
    defaultVariants: {
      presentation: 'modal',
    },
  })

  function close(): void {
    dialog.open = false
  }

  let requested = false
  let closing = false

  function requestClose(event: Event): void {
    if (!supportsTopLayerExit()) event.preventDefault()
    requested = true
    close()
    closing = !dialog.open
  }

  const followOpen: Attachment<HTMLDialogElement> = (element) => {
    if (dialog.open) {
      requested = false
      closing = false
      element.removeAttribute('data-closing')
      if (!element.open) element.showModal()
      return
    }
    if (!element.open) return
    requested = true
    closing = true
    closeDialog(element).catch(() => element.close())
  }

  const followBrowser: Attachment<HTMLDialogElement> = (element) => {
    const onCommand = (event: Event): void => {
      if (!('command' in event)) return
      if (event.command === 'show-modal') {
        dialog.open = true
        // The browser picks what to focus right after this event, so the content must exist by then.
        flushSync()
      }
      if (event.command === 'close') requestClose(event)
    }
    const onCancel = (event: Event): void => {
      if (closedby === 'none') {
        event.preventDefault()
        return
      }
      requestClose(event)
    }
    const onKeydown = (event: KeyboardEvent): void => containTab(element, event)
    const stopCommand = on(element, 'command', onCommand)
    const stopCancel = on(element, 'cancel', onCancel)
    const stopKeydown = on(element, 'keydown', onKeydown)
    return () => {
      stopCommand()
      stopCancel()
      stopKeydown()
    }
  }
</script>

<dialog
  bind:this={ref}
  id={dialog.id}
  {closedby}
  aria-labelledby={dialog.labelled ? `${dialog.id}-title` : undefined}
  aria-describedby={dialog.described ? `${dialog.id}-description` : undefined}
  data-slot="dialog-content"
  data-vaul-no-drag
  data-closable={showCloseButton || undefined}
  class={dialogVariants({ presentation, class: className })}
  onclose={(event) => {
    // A native close event can arrive after the same dialog was asked to reopen.
    if (event.currentTarget.open || (closing && dialog.open)) return
    if (!requested) close()
    requested = false
    onclose?.(event)
  }}
  {@attach followOpen}
  {@attach followBrowser}
  {...restProps}
>
  {#if rendered}
    {@render children?.()}
    <Toaster />
  {/if}
  {#if showCloseButton}
    <Button
      variant="ghost"
      size="icon-sm"
      command="close"
      commandfor={dialog.id}
      aria-label={closeLabel}
      class="absolute top-3 right-3 pointer-coarse:top-2 pointer-coarse:right-2"
    >
      <XIcon strokeWidth={1.75} aria-hidden="true" />
    </Button>
  {/if}
</dialog>
