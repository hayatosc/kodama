<script lang="ts">
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down'
  import { cn, variants } from '#shared/lib/utils.js'
  import * as Command from '../command/index.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import * as Popover from '../popover/index.js'
  import type { ComboboxOption } from './options.js'

  let {
    value = $bindable(''),
    options,
    label,
    placeholder = '選択してください',
    variant = 'field',
    mono = false,
    disabled = false,
    onchange,
    class: className,
  }: {
    value?: string
    options: readonly ComboboxOption[]
    label: string
    placeholder?: string
    variant?: 'field' | 'inline'
    mono?: boolean
    disabled?: boolean
    onchange?: (value: string) => void
    class?: string
  } = $props()

  const id = $props.id()
  const labelId = `${id}-label`
  const valueId = `${id}-value`

  let open = $state(false)
  let query = $state('')

  const field = getFieldState()
  const attributes = $derived(fieldControlAttributes(field, {}))

  const chosen = $derived(options.find((option) => option.value === value))

  const groups = $derived.by(() => {
    const list: { name: string; items: ComboboxOption[] }[] = []
    for (const option of options) {
      const name = option.group ?? ''
      const group = list.find((candidate) => candidate.name === name)
      if (group) group.items.push(option)
      else list.push({ name, items: [option] })
    }
    return list
  })

  export function show(): void {
    if (!disabled) open = true
  }

  function choose(option: ComboboxOption): void {
    value = option.value
    open = false
    onchange?.(option.value)
  }

  const triggerVariants = variants({
    base: 'text-sm font-normal',
    variants: {
      variant: {
        field: 'w-56 justify-between px-2.5',
        inline: 'min-h-7 min-w-0 shrink gap-1 rounded-md px-2 pointer-coarse:min-h-10',
      },
    },
    defaultVariants: {
      variant: 'field',
    },
  })
</script>

<span id={labelId} class="sr-only">{label}</span>
<Popover.Root bind:open>
  <Popover.Trigger
    variant={variant === 'field' ? 'secondary' : 'ghost'}
    {disabled}
    id={attributes.id}
    aria-labelledby={`${labelId} ${valueId}`}
    aria-describedby={attributes['aria-describedby']}
    aria-invalid={attributes['aria-invalid']}
    data-slot="combobox-trigger"
    class={triggerVariants({ variant, class: className })}
  >
    <span
      id={valueId}
      class={cn('min-w-0 truncate', !chosen && 'text-muted-foreground', mono && 'font-mono')}
    >
      {chosen ? (chosen.label ?? chosen.value) : placeholder}
    </span>
    <ChevronDownIcon class="text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
  </Popover.Trigger>
  <Popover.Content
    class="w-64 flex-col overflow-clip p-0 shown:flex"
    align={variant === 'field' ? 'start' : 'end'}
    ontoggle={(event) => {
      if (event.newState === 'closed') query = ''
    }}
  >
    <Command.Root>
      <Command.Input
        bind:value={query}
        placeholder="検索"
        aria-label={`${label}を検索`}
        data-autofocus
      />
      <Command.List>
        <Command.Empty>一致するものがありません</Command.Empty>
        {#each groups as group, index (group.name)}
          {#if index > 0}<Command.Separator />{/if}
          <Command.Group heading={group.name || undefined}>
            {#each group.items as option (option.value)}
              <Command.Item
                value={option.value}
                keywords={option.label ? [option.label] : undefined}
                disabled={option.disabled}
                checked={option.value === value}
                onSelect={() => choose(option)}
              >
                <span class={cn(mono && 'font-mono text-xs')}>{option.label ?? option.value}</span>
              </Command.Item>
            {/each}
          </Command.Group>
        {/each}
      </Command.List>
    </Command.Root>
  </Popover.Content>
</Popover.Root>
