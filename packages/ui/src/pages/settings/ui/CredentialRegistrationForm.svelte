<script lang="ts">
  import { formatDayTime } from '#shared/lib/dates.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

  let {
    class: className,
    current,
    providerLabel,
    disabled,
    onregister,
    children,
  }: {
    class: string
    current: CredentialMetadata | undefined
    providerLabel?: string
    disabled: boolean
    onregister: (expectedCredentialId: string | null) => Promise<void>
    children: Snippet
  } = $props()

  let reviewed = $state.raw<CredentialMetadata>()

  function submit(event: SubmitEvent): void {
    event.preventDefault()
    if (disabled) return
    if (current) reviewed = current
    else void onregister(null)
  }
</script>

<form class={className} onsubmit={submit}>
  {@render children()}
</form>

<AlertDialog.Root
  bind:open={
    () => reviewed !== undefined,
    (open) => {
      if (!open) reviewed = undefined
    }
  }
>
  <AlertDialog.Content>
    {#if reviewed}
      <AlertDialog.Header>
        <AlertDialog.Title>
          {providerLabel ?? reviewed.provider} の認証情報を置き換えますか？
        </AlertDialog.Title>
        <AlertDialog.Description>
          {formatDayTime(reviewed.createdAt)} に登録した
          {reviewed.kind === 'api_key' ? 'API キー' : 'サブスクリプション'}を失効させます。
          この提供元を使うすべてのエージェントが新しい認証情報に切り替わります。古い認証情報は削除され、元に戻せません。
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
        <AlertDialog.Action
          variant="destructive"
          {disabled}
          onclick={() => {
            if (reviewed) void onregister(reviewed.credentialId)
          }}
        >
          置き換える
        </AlertDialog.Action>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>
