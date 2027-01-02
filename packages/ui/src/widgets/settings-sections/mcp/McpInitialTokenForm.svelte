<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'

  let {
    initIssuer = $bindable(''),
    initRegEndpoint = $bindable(''),
    initSecret = $bindable(''),
    saving,
    onsubmit,
  }: {
    initIssuer?: string
    initRegEndpoint?: string
    initSecret?: string
    saving: boolean
    onsubmit: (event: SubmitEvent) => void
  } = $props()
</script>

<form class="mt-3 flex flex-col gap-3" onsubmit={(event) => onsubmit(event)}>
  <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
    <Field.Root>
      <Field.Label>Issuer URL</Field.Label>
      <Input
        name="initIssuer"
        type="url"
        required
        placeholder="https://auth.example.com"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={initIssuer}
        readonly={saving}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>登録エンドポイント</Field.Label>
      <Input
        name="initRegEndpoint"
        type="url"
        required
        placeholder="https://auth.example.com/register"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={initRegEndpoint}
        readonly={saving}
      />
    </Field.Root>
  </div>
  <Field.Root>
    <Field.Label>初期登録トークン</Field.Label>
    <Input
      name="initSecret"
      type="password"
      autocomplete="off"
      required
      bind:value={initSecret}
      readonly={saving}
    />
  </Field.Root>
  <div>
    <Button type="submit" size="sm" variant="secondary" disabled={saving}>
      {saving ? '保存中…' : '初期トークンを保存して開始'}
    </Button>
  </div>
</form>
