<script lang="ts">
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { formatTime } from '../model/admin.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

  let {
    class: className,
    current,
    disabled,
    onregister,
    children,
  }: {
    class: string
    current: CredentialMetadata | undefined
    disabled: boolean
    onregister: (expectedCredentialId: string | null) => Promise<void>
    children: Snippet
  } = $props()

  // A metadata refresh while the dialog is open must not change which credential is approved.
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
        <AlertDialog.Title>{reviewed.provider} の認証情報を置き換えますか？</AlertDialog.Title>
        <AlertDialog.Description>
          {formatTime(reviewed.createdAt)} に登録した
          {reviewed.kind === 'api_key' ? 'API キー' : 'サブスクリプション'}（ID: {reviewed.credentialId}）を失効させます。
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
