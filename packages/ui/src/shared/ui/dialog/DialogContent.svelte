<script lang="ts">
  import XIcon from '@lucide/svelte/icons/x'
  import { on } from 'svelte/events'
  import { topLayerFadeScale } from '#shared/lib/styles.js'
  import {
    closeDialog,
    closeOnBackdrop,
    containTab,
    leavesTextField,
    supportsTopLayerExit,
  } from '#shared/lib/top-layer.js'
  import { cn, variants, type WithElementRef } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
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
    presentation?: 'modal' | 'large' | 'drawer'
    showCloseButton?: boolean
    closeLabel?: string
  } = $props()

  const dialog = getDialogState()

  const scrim = cn(
    '[&:modal]:overscroll-contain',
    'backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-transparent backdrop:transition-[background-color,display,overlay] backdrop:transition-discrete backdrop:duration-150',
    'shown:backdrop:bg-black/32 starting:shown:backdrop:bg-transparent',
  )

  const dialogVariants = variants({
    base: [
      'group/dialog scrollbar-thin overflow-y-auto bg-popover p-6 text-start shadow-lg',
      'flex-col gap-6 open:flex',
      scrim,
    ],
    variants: {
      presentation: {
        modal: [
          'safe-inset m-auto max-h-[calc(var(--safe-height)-2rem)] w-dialog max-w-[calc(var(--safe-width)-2rem)] rounded-xl border',
          topLayerFadeScale,
        ],
        large: [
          'safe-inset m-0 size-full max-h-(--safe-height) max-w-(--safe-width) gap-0 overflow-hidden p-0',
          'md:m-auto md:h-180 md:max-h-[calc(var(--safe-height)-4rem)] md:w-6xl md:max-w-[calc(var(--safe-width)-4rem)] md:rounded-xl md:border',
          topLayerFadeScale,
        ],
        drawer: '',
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

  function requestClose(event: Event): void {
    if (!supportsTopLayerExit()) event.preventDefault()
    requested = true
    close()
  }

  const followOpen: Attachment<HTMLDialogElement> = (element) => {
    if (dialog.open) {
      requested = false
      element.removeAttribute('data-closing')
      if (!element.open) element.showModal()
      return
    }
    if (element.open) closeDialog(element).catch(() => element.close())
  }

  const followBrowser: Attachment<HTMLDialogElement> = (element) => {
    const onCommand = (event: Event): void => {
      if (!('command' in event)) return
      if (event.command === 'show-modal') dialog.open = true
      if (event.command === 'close') requestClose(event)
    }
    const onCancel = (event: Event): void => {
      if (closedby === 'none') {
        event.preventDefault()
        return
      }
      requestClose(event)
    }
    const onKeydown = (event: KeyboardEvent): void => {
      containTab(element, event)
      if (closedby === 'none' || event.keyCode === 229 || !leavesTextField(event)) return
      if (element.querySelector(':popover-open')) return
      event.preventDefault()
      requestClose(event)
    }
    const stopCommand = on(element, 'command', onCommand)
    const stopCancel = on(element, 'cancel', onCancel)
    const stopKeydown = on(element, 'keydown', onKeydown)
    const stopBackdrop = closedby === 'any' ? closeOnBackdrop(element, close) : undefined
    return () => {
      stopCommand()
      stopCancel()
      stopKeydown()
      stopBackdrop?.()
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
  data-closable={showCloseButton || undefined}
  class={dialogVariants({ presentation, class: className })}
  onclose={(event) => {
    // A native close event can arrive after the same dialog has reopened.
    if (event.currentTarget.open) return
    if (!requested) close()
    requested = false
    onclose?.(event)
  }}
  {@attach followOpen}
  {@attach followBrowser}
  {...restProps}
>
  {@render children?.()}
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
