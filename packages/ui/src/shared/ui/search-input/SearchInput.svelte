<script lang="ts">
  import Search from '@lucide/svelte/icons/search'
  import X from '@lucide/svelte/icons/x'
  import * as InputGroup from '../input-group/index.js'

  let {
    ref = $bindable(null),
    value = $bindable(''),
    label,
    placeholder = label,
    clearLabel = '検索をクリア',
    onclear,
    onescape,
    onenter,
  }: {
    ref?: HTMLInputElement | null
    value?: string
    label: string
    placeholder?: string
    clearLabel?: string
    onclear?: () => void
    onescape?: () => void
    onenter?: () => void
  } = $props()

  function clear(): void {
    value = ''
    onclear?.()
    ref?.focus()
  }

  function keydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && onenter) {
      event.preventDefault()
      onenter()
      return
    }
    if (event.key !== 'Escape' || (!value && !onescape)) return
    event.preventDefault()
    if (onescape) onescape()
    else clear()
  }
</script>

<InputGroup.Root>
  <InputGroup.Addon>
    <Search aria-hidden="true" strokeWidth={1.75} />
  </InputGroup.Addon>
  <InputGroup.Input
    type="search"
    bind:ref
    bind:value
    aria-label={label}
    {placeholder}
    autocapitalize="none"
    spellcheck="false"
    onkeydown={keydown}
  />
  {#if value}
    <InputGroup.Addon align="inline-end" class="pe-1">
      <InputGroup.Button class="rounded-full" aria-label={clearLabel} onclick={clear}>
        <X aria-hidden="true" strokeWidth={1.75} />
      </InputGroup.Button>
    </InputGroup.Addon>
  {/if}
</InputGroup.Root>
