<script lang="ts">
  import { reasonOf } from '#shared/lib/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { finishSubscriptionLogin, startSubscriptionLogin } from '../api/settings.remote.js'
  import { CALLBACK_PREFIX, isCallbackAddress, loginFailure } from '../model/admin.js'
  import { reportRegistration } from '../model/feedback.js'
  import type { SubscriptionLoginStart } from '@kodama/agents/protocol'

  let { onsettled }: { onsettled: () => void } = $props()

  /** The sign-in under way. */
  let pending: SubscriptionLoginStart | undefined = $state.raw()
  let callbackUrl = $state('')
  let starting = $state(false)
  let finishing = $state(false)
  let card: HTMLElement | null = $state(null)
  /** Numbers the starts, so only the latest one becomes the sign-in under way. */
  let starts = 0

  /** Start a sign-in; finishing it replaces the provider's credential. */
  export async function begin(): Promise<void> {
    const run = ++starts
    starting = true
    try {
      const start = await startSubscriptionLogin({ provider: 'openai' })
      if (run !== starts) return
      pending = start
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
    finishing = true
    try {
      const receipt = await finishSubscriptionLogin({ login: current.login, callbackUrl })
      // A sign-in started while this one was finishing stays on the form.
      if (pending === current) {
        pending = undefined
        callbackUrl = ''
      }
      reportRegistration(receipt, 'ChatGPT でログインしました')
    } catch (failure) {
      toast('ログインできませんでした', {
        description: loginFailure(reasonOf(failure)),
        variant: 'destructive',
      })
    } finally {
      onsettled()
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
    <Card.Title>ChatGPT でログイン</Card.Title>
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
                window.open(pending?.authorizationUrl, '_blank', 'noopener,noreferrer')}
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
      <Button disabled={starting} onclick={() => void begin()}>ログイン</Button>
    {/if}
  </Card.Content>
</Card.Root>
