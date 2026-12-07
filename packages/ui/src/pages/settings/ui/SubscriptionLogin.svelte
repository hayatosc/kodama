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
  import type { createSubscriptionLogin } from '../model/subscription-login.svelte.js'

  let {
    session,
    onsettled,
  }: {
    session: ReturnType<typeof createSubscriptionLogin>
    onsettled: () => void
  } = $props()

  let callbackUrl = $state('')
  let card: HTMLElement | null = $state(null)

  // A start can settle in another instance after this form mounts. Its callback must be repasted.
  $effect(() => {
    if (session.pending) callbackUrl = ''
  })

  /** Start a sign-in; finishing it replaces the provider's credential. */
  export async function begin(): Promise<void> {
    const run = ++session.starts
    session.starting = true
    try {
      const start = await startSubscriptionLogin({ provider: 'openai' })
      if (run !== session.starts) return
      session.pending = start
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    } catch (failure) {
      if (run !== session.starts) return
      toast('ログインを開始できませんでした', {
        description: loginFailure(reasonOf(failure)),
        variant: 'destructive',
      })
    } finally {
      if (run === session.starts) session.starting = false
    }
  }

  /** Drop the sign-in under way, and any start still answering, which would reopen it. */
  function cancel(): void {
    session.starts++
    session.starting = false
    session.pending = undefined
    callbackUrl = ''
  }

  async function finish(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!session.pending || session.finishing) return
    const current = session.pending
    session.finishing = true
    try {
      const receipt = await finishSubscriptionLogin({ login: current.login, callbackUrl })
      // A sign-in started while this one was finishing stays on the form.
      if (session.pending === current) {
        session.pending = undefined
        callbackUrl = ''
      }
      reportRegistration(receipt, 'ChatGPT でログインしました')
    } catch (failure) {
      const reason = reasonOf(failure)
      const categorized = reason.startsWith('credential_login: ')
      toast(
        categorized && reason !== 'credential_login: in_progress'
          ? 'ログインできませんでした'
          : 'ログインの完了を確認できませんでした',
        {
          description: categorized
            ? loginFailure(reason)
            : '同じログインと URL で、もう一度完了をお試しください',
          variant: 'destructive',
        },
      )
    } finally {
      onsettled()
      session.finishing = false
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
    {#if session.pending}
      <form class="flex flex-col gap-4" onsubmit={finish}>
        <ol class="flex list-decimal flex-col gap-4 ps-5 text-sm">
          <li>
            <Button
              size="sm"
              variant="secondary"
              onclick={() =>
                window.open(session.pending?.authorizationUrl, '_blank', 'noopener,noreferrer')}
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
                readonly={session.finishing}
              />
            </Field.Root>
          </li>
        </ol>
        <div class="flex gap-2">
          <Button type="submit" disabled={session.finishing || !isCallbackAddress(callbackUrl)}>
            ログインを完了
          </Button>
          <Button variant="ghost" disabled={session.finishing} onclick={cancel}>キャンセル</Button>
        </div>
      </form>
    {:else}
      <Button disabled={session.starting} onclick={() => void begin()}>ログイン</Button>
    {/if}
  </Card.Content>
</Card.Root>
