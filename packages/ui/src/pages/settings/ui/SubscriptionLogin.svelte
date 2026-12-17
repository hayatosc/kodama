<script lang="ts">
  import { isRefused, reasonOf } from '#shared/lib/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { finishSubscriptionLogin, startSubscriptionLogin } from '../api/settings.remote.js'
  import { CALLBACK_PREFIX, isCallbackAddress, loginFailure } from '../model/admin.js'
  import { reportCredentialChanged, reportRegistration } from '../model/feedback.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import type { createSubscriptionLogin } from '../model/subscription-login.svelte.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  let {
    current,
    readable,
    session,
    onsettled,
  }: {
    session: ReturnType<typeof createSubscriptionLogin>
    current: CredentialMetadata | undefined
    readable: boolean
    onsettled: () => void
  } = $props()

  let callbackUrl = $derived.by(() => {
    void session.pending
    return ''
  })
  const finishDisabled = $derived(!readable || session.finishing || !isCallbackAddress(callbackUrl))
  let card: HTMLElement | null = $state(null)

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

  function cancel(): void {
    session.starts++
    session.starting = false
    session.pending = undefined
    callbackUrl = ''
  }

  async function finish(expectedCredentialId: string | null): Promise<void> {
    if (!session.pending || session.finishing) return
    const pending = session.pending
    session.finishing = true
    try {
      const receipt = await finishSubscriptionLogin({
        login: pending.login,
        callbackUrl,
        expectedCredentialId,
      })
      if (session.pending === pending) {
        session.pending = undefined
        callbackUrl = ''
      }
      reportRegistration(receipt, 'ChatGPT でログインしました')
    } catch (failure) {
      const reason = reasonOf(failure)
      if (reason === 'credential_changed') {
        reportCredentialChanged()
        return
      }
      const decided = isRefused(failure) && reason !== 'credential_login: in_progress'
      toast(decided ? 'ログインできませんでした' : 'ログインが完了したか分かりません', {
        description: decided
          ? loginFailure(reason)
          : '同じ URL のまま、もう一度「ログインを完了」を押してください',
        variant: 'destructive',
      })
    } finally {
      onsettled()
      session.finishing = false
    }
  }
</script>

<Card.Root bind:ref={card}>
  <Card.Header>
    <Card.Title>ChatGPT でログイン</Card.Title>
  </Card.Header>
  <Card.Content>
    {#if session.pending}
      <CredentialRegistrationForm
        class="flex flex-col gap-4"
        {current}
        disabled={finishDisabled}
        onregister={finish}
      >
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
          <Button type="submit" disabled={finishDisabled}>
            {current ? 'ログインして置き換える' : 'ログインを完了'}
          </Button>
          <Button variant="ghost" disabled={session.finishing} onclick={cancel}>キャンセル</Button>
        </div>
      </CredentialRegistrationForm>
    {:else}
      <Button disabled={session.starting} onclick={() => void begin()}>ログイン</Button>
    {/if}
  </Card.Content>
</Card.Root>
