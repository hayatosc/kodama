<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'

  let {
    bearerSecret = $bindable(''),
    starting,
    saving,
    requestId,
    onconnect,
  }: {
    bearerSecret?: string
    starting: boolean
    saving: boolean
    requestId?: string | undefined
    onconnect: () => void
  } = $props()
</script>

<form
  class="flex flex-col gap-3 border-t pt-3 @lg:flex-row @lg:items-end"
  onsubmit={(event) => {
    event.preventDefault()
    onconnect()
  }}
>
  <Field.Root class="flex-1">
    <Field.Label>固定 Bearer トークン</Field.Label>
    <Input
      name="bearerSecret"
      type="password"
      autocomplete="off"
      required
      bind:value={bearerSecret}
      readonly={saving}
    />
  </Field.Root>
  <Button
    type="submit"
    size="sm"
    variant="secondary"
    disabled={starting || saving || bearerSecret.trim().length === 0}
  >
    {saving ? '登録中…' : requestId ? 'Bearer を登録して再開' : 'Bearer を登録して同期'}
  </Button>
</form>
