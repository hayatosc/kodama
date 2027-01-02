<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'

  let {
    scopeInput = $bindable(''),
    issuerInput = $bindable(''),
    initialTokenIdInput = $bindable(''),
    starting,
    onstart,
  }: {
    scopeInput?: string
    issuerInput?: string
    initialTokenIdInput?: string
    starting: boolean
    onstart: () => void
  } = $props()
</script>

<form
  class="mt-3 flex flex-col gap-3"
  onsubmit={(event) => {
    event.preventDefault()
    onstart()
  }}
>
  <div class="grid grid-cols-1 gap-3 @lg:grid-cols-2">
    <Field.Root>
      <Field.Label>要求スコープ</Field.Label>
      <Input
        name="oauthScope"
        placeholder="read write"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={scopeInput}
        readonly={starting}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>Issuer URL</Field.Label>
      <Input
        name="oauthIssuer"
        type="url"
        placeholder="https://auth.example.com"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        bind:value={issuerInput}
        readonly={starting}
      />
    </Field.Root>
  </div>
  <Field.Root>
    <Field.Label>初期登録トークン ID</Field.Label>
    <Input
      name="initialTokenId"
      placeholder="保存済みクレデンシャル UUID"
      autocorrect="off"
      autocapitalize="none"
      spellcheck="false"
      bind:value={initialTokenIdInput}
      readonly={starting}
    />
  </Field.Root>
  <div>
    <Button type="submit" size="sm" variant="secondary" disabled={starting}>
      {starting ? '準備中…' : '指定値で OAuth を開始'}
    </Button>
  </div>
</form>
