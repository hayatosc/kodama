<script lang="ts">
  import * as Select from '../select/index.js'
  import Row from './SettingsListRow.svelte'

  let {
    label,
    accessibleLabel,
    options,
    placeholder,
    disabled = false,
    value = $bindable(''),
  }: {
    label: string
    accessibleLabel?: string
    options: readonly { value: string; label: string }[]
    placeholder?: string
    disabled?: boolean
    value?: string
  } = $props()
</script>

<Row {label} class="flex-wrap gap-x-1 gap-y-0">
  <Select.Root size="inline" bind:value {disabled} aria-label={accessibleLabel} class="ms-auto">
    {#if placeholder && !value}
      <Select.Item value="" disabled>{placeholder}</Select.Item>
    {/if}
    {#each options as option (option.value)}
      <Select.Item value={option.value}>{option.label}</Select.Item>
    {/each}
  </Select.Root>
</Row>
