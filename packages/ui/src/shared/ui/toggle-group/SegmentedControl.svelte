<script lang="ts" generics="T extends { id: string; label: string }">
  import { cn } from '#shared/lib/utils.js'
  import Root from './ToggleGroup.svelte'
  import Item from './ToggleGroupItem.svelte'

  let {
    label,
    options,
    selected,
    onselect,
  }: {
    label: string
    options: readonly T[]
    selected: string | undefined
    onselect: (item: T) => void
  } = $props()
</script>

<div class="@container min-w-0">
  <Root
    aria-label={label}
    bind:value={
      () => selected ?? '',
      (value) => {
        const option = options.find((item) => item.id === value)
        if (option) onselect(option)
      }
    }
    class={cn(
      'flex w-fit max-w-full flex-wrap rounded-lg bg-muted p-1',
      options.length === 4 && '@max-lg:grid @max-lg:w-full @max-lg:grid-cols-2',
      options.length === 3 && '@max-sm:grid @max-sm:w-full @max-sm:grid-cols-3',
    )}
  >
    {#each options as item (item.id)}
      <Item
        value={item.id}
        class="h-auto min-h-8 min-w-0 rounded-md px-0.5 py-1 text-center wrap-anywhere whitespace-normal aria-pressed:border-transparent aria-pressed:bg-background aria-pressed:shadow-sm @sm:px-2 @lg:px-3 pointer-coarse:min-h-11"
      >
        {item.label}
      </Item>
    {/each}
  </Root>
</div>
