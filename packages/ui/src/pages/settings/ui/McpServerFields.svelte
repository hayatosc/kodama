<script lang="ts">
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import UrlField from './UrlField.svelte'

  let {
    name = $bindable(),
    endpoint = $bindable(),
    editing = false,
    readonly = false,
  }: {
    name: string
    endpoint: string
    editing?: boolean
    readonly?: boolean
  } = $props()
</script>

<Field.Root class={editing ? '@xl:w-44' : undefined}>
  <Field.Label>表示名</Field.Label>
  <Input
    name={editing ? 'editName' : 'mcpName'}
    required
    maxlength={128}
    placeholder="Linear"
    bind:value={name}
    {readonly}
    autofocus={!editing}
  />
</Field.Root>
<UrlField
  class={editing ? 'min-w-0 flex-1' : undefined}
  name={editing ? 'editEndpoint' : 'mcpEndpoint'}
  label="エンドポイント URL"
  required
  placeholder="https://mcp.example.com/v1"
  bind:value={endpoint}
  {readonly}
/>
