<script lang="ts">
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { syncUserInvalid } from '#shared/lib/user-invalid.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLSelectAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(),
    size = 'default',
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLSelectAttributes, 'size' | 'multiple'>, HTMLSelectElement> & {
    /** `default` for forms; `sm` is the 28px trigger at the right edge of a settings row. */
    size?: 'default' | 'sm'
  } = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, {
      id,
      'aria-describedby': describedBy,
      'aria-invalid': invalid,
    }),
  )
  const controlled = $derived(attributes['aria-invalid'] !== undefined)

  /**
   * The menu surface of design/components/Select, faded in from @starting-style. It opens below
   * the trigger and flips only when it would not fit; the browser's default opens toward whichever
   * side has more room, which puts it above a trigger in the lower half for no reason.
   */
  const picker = [
    'picker:my-1 picker:max-h-65 picker:rounded-xl picker:border picker:bg-popover picker:p-1 picker:shadow-lg',
    'picker:[appearance:base-select] picker:[min-inline-size:anchor-size(width)] picker:[position-try-order:normal]',
    'picker:opacity-0 picker:transition-[opacity,display,overlay] picker:duration-150 picker:transition-discrete',
    'open:picker:opacity-100 starting:open:picker:opacity-0',
  ]
</script>

<!--
  A native <select>, opted into the customizable select where the browser has it
  (branded-select-styling): the browser handles the keyboard, the top layer, and form
  submission. Elsewhere it opens the system menu with the same trigger. Give it a <label>.
  design/components/Select: the trigger is 36px with a 1px input border. Below 768px the text is
  16px, so iOS does not zoom on focus, and touch screens get a 48px trigger (forms guide).
  Where the select is customizable, lucide's chevron-down sits over its end in place of the
  browser's arrow, turned up while the menu is open (animated-select-picker); a select cannot
  hold it, so both sit in a wrapper, which takes `class`. Elsewhere the system arrow stays.
-->
<span class={cn('relative inline-grid', className)}>
  <select
    bind:this={ref}
    bind:value
    data-slot="select"
    data-size={size}
    {...attributes}
    class={cn(
      'col-start-1 row-start-1 inline-flex w-full items-center justify-between gap-2 text-base md:text-sm',
      'border border-input bg-background',
      'base-select:[appearance:base-select] base-select:[&::picker-icon]:hidden',
      'user-invalid:border-destructive aria-invalid:border-destructive',
      'disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-12',
      size === 'default'
        ? 'h-9 min-w-55 rounded-lg px-2.5 base-select:pe-8.5'
        : 'h-7 rounded-md px-2 hover:bg-accent base-select:pe-8',
      picker,
    )}
    {@attach controlled ? undefined : syncUserInvalid}
    {...restProps}
  >
    {@render children?.()}
  </select>
  <ChevronDownIcon
    aria-hidden="true"
    strokeWidth={1.75}
    class={cn(
      'pointer-events-none col-start-1 row-start-1 hidden size-4 self-center justify-self-end text-muted-foreground',
      'motion-safe:transition-[rotate] motion-safe:duration-150 base-select:block [select:disabled~&]:opacity-40 [select:open~&]:rotate-180',
      size === 'default' ? 'me-2.5' : 'me-2',
    )}
  />
</span>
