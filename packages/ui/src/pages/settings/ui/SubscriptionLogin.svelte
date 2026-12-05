<script lang="ts">
  import { reasonOf } from '#shared/lib/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { finishSubscriptionLogin, startSubscriptionLogin } from '../api/settings.remote.js'
  import { CALLBACK_PREFIX, isCallbackAddress, loginFailure } from '../model/admin.js'
  import type { CredentialMetadata, SubscriptionLoginStart } from '@kodama/agents/protocol'

  let { names }: { names: ReadonlyMap<string, string> } = $props()

  /** The sign-in under way, and the credential it replaces, by name, when it logs in again. */
  let pending:
    | {
        start: SubscriptionLoginStart
        replaces: { credential: CredentialMetadata; name: string } | undefined
      }
    | undefined = $state.raw()
  let callbackUrl = $state('')
  let starting = $state(false)
  let finishing = $state(false)
  let card: HTMLElement | null = $state(null)
  /** Numbers the starts, so only the latest one becomes the sign-in under way. */
  let starts = 0

  /** Start a sign-in; with `replaces`, the new credential takes over that one's agents. */
  export async function begin(replaces?: {
    credential: CredentialMetadata
    name: string
  }): Promise<void> {
    const run = ++starts
    starting = true
    try {
      const start = await startSubscriptionLogin({
        provider: 'openai',
        ...(replaces ? { reauthorizes: replaces.credential.credentialId } : {}),
      })
      if (run !== starts) return
      pending = { start, replaces }
      callbackUrl = ''
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    } catch (failure) {
      if (run !== starts) return
      toast('ログインを開始できませんでした', {
        description: loginFailure(reasonOf(failure)),
        variant: 'destructive',
      })
    } finally {
      if (run === starts) starting = false
    }
  }

  /** Drop the sign-in under way, and any start still answering, which would reopen it. */
  function cancel(): void {
    starts++
    starting = false
    pending = undefined
    callbackUrl = ''
  }

  async function finish(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!pending) return
    const current = pending
    const { start, replaces } = current
    finishing = true
    try {
      const result = await finishSubscriptionLogin({
        login: start.login,
        callbackUrl,
        ...(replaces ? { replaces: replaces.credential.credentialId } : {}),
      })
      // A sign-in started while this one was finishing stays on the form.
      if (pending === current) {
        pending = undefined
        callbackUrl = ''
      }
      const moved = result.moved.map((id) => names.get(id) ?? id).join('、')
      const skipped = result.skipped.map((id) => names.get(id) ?? id).join('、')
      if (result.accountUnverified)
        toast('ログインしましたが、エージェントの認証情報は切り替えていません', {
          description: `以前と同じ ChatGPT アカウントか確認できませんでした。アカウントを確かめてから、${(result.unmoved ?? []).map((id) => names.get(id) ?? id).join('、')} に新しい認証情報（…${result.credential.last4}）を一覧から割り当ててください。`,
          variant: 'destructive',
        })
      else if (result.unmoved === undefined)
        toast('ログインしましたが、以前の認証情報を使っていたエージェントを確認できませんでした', {
          description: `新しい認証情報（…${result.credential.last4}）を一覧から割り当ててください。`,
          variant: 'destructive',
        })
      else if (result.unmoved.length > 0)
        toast('ログインしましたが、一部のエージェントに割り当てられませんでした', {
          description: `${result.unmoved.map((id) => names.get(id) ?? id).join('、')} には一覧から手動で割り当ててください。`,
          variant: 'destructive',
        })
      else
        toast('ChatGPT でログインしました', {
          ...(moved || skipped
            ? {
                description: [
                  moved ? `${moved} は新しい認証情報に切り替えました。` : '',
                  skipped ? `${skipped} は別の認証情報を使用しているため、変更していません。` : '',
                ].join(''),
              }
            : {}),
          variant: 'success',
          duration: 4000,
        })
    } catch (failure) {
      toast('ログインできませんでした', {
        description: loginFailure(reasonOf(failure)),
        variant: 'destructive',
      })
    } finally {
      finishing = false
    }
  }
</script>

<!--
  Signing in with a ChatGPT subscription. ChatGPT sends the browser back to 127.0.0.1:1455, where
  only the CLI listens, so the operator copies that address from the failed page into the form.
-->
<Card.Root bind:ref={card}>
  <Card.Header>
    <Card.Title>
      {pending?.replaces ? `${pending.replaces.name}に再ログイン` : 'ChatGPT のサブスクリプション'}
    </Card.Title>
  </Card.Header>
  <Card.Content>
    {#if pending}
      <form class="flex flex-col gap-4" onsubmit={finish}>
        <ol class="flex list-decimal flex-col gap-4 ps-5 text-sm">
          <li>
            <Button
              size="sm"
              variant="secondary"
              onclick={() =>
                window.open(pending?.start.authorizationUrl, '_blank', 'noopener,noreferrer')}
            >
              ChatGPT を開く
            </Button>
          </li>
          <li>
            <Field.Root>
              <Field.Label>サインイン後にリダイレクトされたページの URL</Field.Label>
              <Input
                name="callbackUrl"
                type="url"
                autocomplete="off"
                placeholder={`${CALLBACK_PREFIX}code=…`}
                bind:value={callbackUrl}
                required
                readonly={finishing}
              />
            </Field.Root>
          </li>
        </ol>
        <div class="flex gap-2">
          <Button type="submit" disabled={finishing || !isCallbackAddress(callbackUrl)}>
            ログインを完了
          </Button>
          <Button variant="ghost" disabled={finishing} onclick={cancel}>キャンセル</Button>
        </div>
      </form>
    {:else}
      <Button disabled={starting} onclick={() => void begin()}>ChatGPT でログイン</Button>
    {/if}
  </Card.Content>
</Card.Root>
