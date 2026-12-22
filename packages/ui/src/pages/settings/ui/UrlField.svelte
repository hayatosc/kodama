<script lang="ts">
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'

  let {
    name,
    label,
    value = $bindable(),
    placeholder,
    required = false,
    readonly = false,
    class: className,
  }: {
    name: string
    label: string
    value: string
    placeholder?: string
    required?: boolean
    readonly?: boolean
    class?: string
  } = $props()
</script>

<Field.Root class={className}>
  <Field.Label>{label}</Field.Label>
  <Input
    type="url"
    {name}
    {required}
    {placeholder}
    autocorrect="off"
    autocapitalize="none"
    spellcheck="false"
    bind:value
    {readonly}
  />
</Field.Root>
