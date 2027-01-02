<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'

  let {
    clientIssuer = $bindable(''),
    clientId = $bindable(''),
    clientMethod = $bindable('none'),
    clientSecret = $bindable(''),
    saving,
    onsubmit,
  }: {
    clientIssuer?: string
    clientId?: string
    clientMethod?: 'none' | 'client_secret_basic' | 'client_secret_post'
    clientSecret?: string
    saving: boolean
    onsubmit: (event: SubmitEvent) => void
  } = $props()
</script>

<form class="mt-3 flex flex-col gap-3" onsubmit={(event) => onsubmit(event)}>
  <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
    <Field.Root>
      <Field.Label>Issuer URL</Field.Label>
      <Input
        name="clientIssuer"
        type="url"
        required
        placeholder="https://auth.example.com"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={clientIssuer}
        readonly={saving}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>クライアント ID</Field.Label>
      <Input
        name="clientId"
        required
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={clientId}
        readonly={saving}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>トークン認証方式</Field.Label>
      <Select.Root bind:value={clientMethod} disabled={saving}>
        <Select.Item value="none">none（公開クライアント）</Select.Item>
        <Select.Item value="client_secret_basic">client_secret_basic</Select.Item>
        <Select.Item value="client_secret_post">client_secret_post</Select.Item>
      </Select.Root>
    </Field.Root>
    {#if clientMethod !== 'none'}
      <Field.Root>
        <Field.Label>クライアントシークレット</Field.Label>
        <Input
          name="clientSecret"
          type="password"
          autocomplete="off"
          required
          bind:value={clientSecret}
          readonly={saving}
        />
      </Field.Root>
    {/if}
  </div>
  <div>
    <Button type="submit" size="sm" variant="secondary" disabled={saving}>
      {saving ? '保存中…' : 'クライアントを保存して開始'}
    </Button>
  </div>
</form>
