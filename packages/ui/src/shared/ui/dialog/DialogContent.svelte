<script lang="ts">
  import XIcon from '@lucide/svelte/icons/x'
  import { topLayerFadeScale } from '#shared/lib/styles.js'
  import {
    closeDialog,
    closeOnBackdrop,
    containTab,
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
    /**
     * How the dialog may close besides its buttons: `any` also closes on Esc and a click on the
     * backdrop (the default), `closerequest` on Esc only, `none` only from code or a button.
     */
    closedby?: 'any' | 'closerequest' | 'none'
    /**
     * `modal` centers and scales the dialog; `large` fills a phone's screen and is a centered
     * 1152 × 720px window from `md`, without padding, for a dialog with its own panes and
     * scrolling; `drawer` lets DrawerContent own placement and slide motion.
     */
    presentation?: 'modal' | 'large' | 'drawer'
    /** The × button at the top right. */
    showCloseButton?: boolean
    /** The × button's accessible name. */
    closeLabel?: string
  } = $props()

  const dialog = getDialogState()

  /**
   * The scrim fades with the dialog. overflow and overscroll-behavior keep scrolling over the scrim
   * or inside the dialog from moving the page behind it (prevent-page-scroll-under-modal-dialog).
   */
  const scrim = cn(
    '[&:modal]:overscroll-contain',
    'backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-transparent backdrop:transition-[background-color,display,overlay] backdrop:transition-discrete backdrop:duration-150',
    'shown:backdrop:bg-black/32 starting:shown:backdrop:bg-transparent',
  )

  const dialogVariants = variants({
    base: [
      'group/dialog overflow-y-auto bg-popover p-6 text-start shadow-lg',
      'open:flex open:flex-col open:gap-6',
      scrim,
    ],
    variants: {
      presentation: {
        modal: [
          'm-auto max-h-[calc(100%-2rem)] w-dialog max-w-[calc(100%-2rem)] rounded-xl border',
          topLayerFadeScale,
        ],
        large: [
          'm-0 size-full max-h-full max-w-full overflow-hidden p-0 open:gap-0',
          'md:m-auto md:h-180 md:max-h-[calc(100%-4rem)] md:w-6xl md:max-w-[calc(100%-4rem)] md:rounded-xl md:border',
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

  /**
   * Opens the dialog as a modal, or closes it with its exit transition, when `open` changes.
   * Reopening while a fallback exit is still playing removes `data-closing`, which cancels the
   * pending close (see closeDialog).
   */
  const followOpen: Attachment<HTMLDialogElement> = (element) => {
    if (dialog.open) {
      element.removeAttribute('data-closing')
      if (!element.open) element.showModal()
      return
    }
    if (element.open) closeDialog(element).catch(() => element.close())
  }

  /**
   * Keeps `open` in step with the browser: Trigger opens the dialog with an invoker command, and
   * Esc, the backdrop, and Close shut it. Where the top layer cannot hold a closing dialog, those
   * closes are held back and replayed through `followOpen`, so the exit transition still plays.
   * Where `closedby` is missing, Esc is held back for `none`, and the backdrop gets a listener.
   */
  const followBrowser: Attachment<HTMLDialogElement> = (element) => {
    const onCommand = (event: Event): void => {
      if (!('command' in event)) return
      if (event.command === 'show-modal') dialog.open = true
      if (event.command === 'close' && !supportsTopLayerExit()) {
        event.preventDefault()
        close()
      }
    }
    const onCancel = (event: Event): void => {
      if (closedby === 'none') {
        event.preventDefault()
        return
      }
      if (!supportsTopLayerExit()) {
        event.preventDefault()
        close()
      }
    }
    const onKeydown = (event: KeyboardEvent): void => containTab(element, event)
    element.addEventListener('command', onCommand)
    element.addEventListener('cancel', onCancel)
    element.addEventListener('keydown', onKeydown)
    const stopBackdrop = closedby === 'any' ? closeOnBackdrop(element, close) : undefined
    return () => {
      element.removeEventListener('command', onCommand)
      element.removeEventListener('cancel', onCancel)
      element.removeEventListener('keydown', onKeydown)
      stopBackdrop?.()
    }
  }
</script>

<!--
  A native modal <dialog> (dialog guide): the browser makes the page inert, traps and returns
  focus, puts the dialog in the top layer, and closes it on Esc. It is named by Title and
  described by Description. It is 400px wide, with 24px padding, rounded-xl,
  the large shadow, and a 32% black scrim.
-->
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
    close()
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
      class="absolute top-3 right-3"
    >
      <XIcon strokeWidth={1.75} aria-hidden="true" />
    </Button>
  {/if}
</dialog>
