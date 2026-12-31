<script lang="ts">
  import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
  import { isRefused, reasonOf } from '#shared/api/failure.js'
  import { useInterval } from '#shared/lib/effects/index.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button, buttonVariants, CopyButton } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Section from '#shared/ui/section/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { finishSubscriptionLogin, startSubscriptionLogin } from '../api/settings.remote.js'
  import { isCallbackAddress, loginFailure } from '../model/admin.js'
  import { reportCredentialChanged, reportRegistration } from '../model/feedback.js'
  import { CallbackInput } from '../model/inputs.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import type { createSubscriptionLogin } from '../model/subscription-login.svelte.js'
  import type { CredentialMetadata, SubscriptionLoginStart } from '@kodama/agents/protocol'

  let {
    provider,
    providerName,
    current,
    readable,
    session,
    onsettled,
    blocked = false,
    secondary = false,
    options = {},
  }: {
    provider: string
    providerName: string
    session: ReturnType<typeof createSubscriptionLogin>
    current: CredentialMetadata | undefined
    readable: boolean
    onsettled: () => void
    /** The sign-in still needs a client id or secret the operator has not entered. */
    blocked?: boolean
    secondary?: boolean
    options?: {
      clientId?: string
      clientSecret?: string
      enterpriseDomain?: string
      gateway?: string
    }
  } = $props()

  let callbackUrl = $state('')
  let checking = $state(false)
  let answerRequested = false
  const busy = $derived(session.finishing && !checking)
  const callbackError = $derived(issueOf(CallbackInput, callbackUrl))
  const device = $derived(session.pending?.mode === 'device')
  const choosing = $derived(session.pending?.mode === 'prompt')
  const finishDisabled = $derived(
    !readable ||
      busy ||
      callbackError !== undefined ||
      (device
        ? false
        : choosing
          ? session.pending?.prompt?.type === 'select' ||
            (session.pending?.prompt?.type !== 'text' && callbackUrl.trim().length < 1)
          : provider === 'openai'
            ? !isCallbackAddress(callbackUrl)
            : callbackUrl.trim().length < 1),
  )
  let card: HTMLElement | null = $state(null)
  const serviceName = $derived(provider === 'openai' ? 'ChatGPT' : providerName)
  const openLabel = $derived(provider === 'openai' ? 'ChatGPT を開く' : 'サインイン画面を開く')
  const doneLabel = $derived(
    device
      ? current
        ? 'ログインして置き換える'
        : 'ログインを確認'
      : current
        ? 'ログインして置き換える'
        : choosing
          ? '選んで続ける'
          : 'ログインを完了',
  )

  export async function begin(): Promise<void> {
    const run = ++session.starts
    session.starting = true
    try {
      const start = await answerWithin(
        startSubscriptionLogin({
          provider,
          ...options,
          expectedCredentialId: current?.credentialId ?? null,
        }),
        LONG_ANSWER_MS,
      )
      if (run !== session.starts) return
      session.pending = start
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    } catch (failure) {
      if (run !== session.starts) return
      toast('ログインを開始できませんでした', {
        description: loginFailure(reasonOf(failure), serviceName),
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

  function isCredential(
    value: CredentialMetadata | SubscriptionLoginStart,
  ): value is CredentialMetadata {
    return 'credentialId' in value
  }

  async function finish(
    expectedCredentialId: string | null,
    quiet = false,
    answer?: string,
  ): Promise<void> {
    if (!session.pending) return
    if (session.finishing) {
      if (checking && !quiet) answerRequested = true
      return
    }
    const pending = session.pending
    let settled = true
    answerRequested = !quiet
    checking = quiet
    session.finishing = true
    try {
      const step = await answerWithin(
        finishSubscriptionLogin({
          login: pending.login,
          callbackUrl:
            answer ?? (pending.mode === 'device' && !pending.prompt ? 'device' : callbackUrl),
          expectedCredentialId,
        }),
        LONG_ANSWER_MS,
      )
      if (isCredential(step)) {
        if (session.pending === pending) {
          session.pending = undefined
          callbackUrl = ''
        }
        reportRegistration(
          step,
          provider === 'openai'
            ? 'ChatGPT でログインしました'
            : `${providerName} にログインしました`,
        )
        return
      }
      settled = false
      if (session.pending !== pending) return
      session.pending = step
      callbackUrl = ''
    } catch (failure) {
      const reason = reasonOf(failure)
      if (session.pending !== pending) return
      const ended = provider !== 'openai'
      if (reason === 'credential_changed') {
        if (ended) session.pending = undefined
        reportCredentialChanged()
        return
      }
      if (reason === 'credential_login: pending') {
        settled = false
        if (answerRequested) toast('まだサインインが完了していません')
        return
      }
      const decided = isRefused(failure) && reason !== 'credential_login: in_progress'
      if (decided && ended) cancel()
      if (!decided && !answerRequested) {
        settled = false
        return
      }
      toast(decided ? 'ログインできませんでした' : 'ログインが完了したか分かりません', {
        description: decided
          ? loginFailure(reason, serviceName)
          : '同じ手続きのまま、もう一度完了を押してください',
        variant: 'destructive',
      })
    } finally {
      if (settled) onsettled()
      session.finishing = false
      checking = false
    }
  }

  useInterval(
    () => {
      if (!session.finishing) void finish(current?.credentialId ?? null, true)
    },
    () =>
      session.pending?.provider === provider &&
      session.pending.mode === 'device' &&
      !session.pending.prompt
        ? 3_000
        : null,
  )

  const codeId = $props.id()
</script>

{#snippet signInLink(url: string | undefined)}
  {#if url}
    <li>
      <a
        href={url}
        target="_blank"
        rel="external noopener noreferrer"
        class={buttonVariants({ size: 'sm', variant: device ? 'primary' : 'secondary' })}
      >
        {openLabel}
      </a>
    </li>
  {/if}
{/snippet}

<!--
  Subscription sign-in. Redirect providers leave the browser on a loopback address the Worker
  cannot receive, so the operator pastes that address. Device-code providers show a code instead.
-->
<Section.Root bind:ref={card}>
  <Section.Header>
    <Section.Title>
      {`${serviceName} でログイン`}
    </Section.Title>
  </Section.Header>
  <Section.Content>
    {#if session.pending?.provider === provider}
      <CredentialRegistrationForm
        class="flex flex-col gap-4"
        {current}
        providerLabel={providerName}
        disabled={finishDisabled}
        onregister={finish}
      >
        {#if choosing && session.pending.prompt?.type === 'select'}
          <div class="flex flex-wrap items-center gap-2">
            {#each session.pending.prompt.options ?? [] as option (option.id)}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                class="w-fit"
                disabled={busy}
                onclick={() => void finish(current?.credentialId ?? null, false, option.id)}
              >
                {option.label}
              </Button>
            {/each}
          </div>
        {:else if session.pending.mode === 'device' && session.pending.userCode}
          <ol class="flex list-decimal flex-col gap-4 ps-5 text-sm">
            {@render signInLink(session.pending.authorizationUrl)}
            <li>
              <div class="flex flex-wrap items-center gap-2">
                <code
                  id={codeId}
                  class="mono-sm min-w-0 rounded-md bg-muted px-2 py-1 text-base tracking-widest wrap-anywhere select-all"
                >
                  {session.pending.userCode}
                </code>
                <CopyButton for={codeId} what="コード" />
              </div>
            </li>
          </ol>
          <p class="text-sm text-muted-foreground">
            サインイン画面でコードを入力すると、ログインは自動で完了します。
          </p>
        {:else}
          <ol class="flex list-decimal flex-col gap-4 ps-5 text-sm">
            {@render signInLink(session.pending.authorizationUrl)}
            <li>
              <Field.Root invalid={callbackError !== undefined}>
                <Field.Label>
                  {provider === 'openai'
                    ? 'リダイレクト URL'
                    : session.pending.prompt?.type === 'text'
                      ? '入力'
                      : 'コード'}
                </Field.Label>
                <Input
                  name="callbackUrl"
                  type={provider === 'openai' ? 'url' : 'text'}
                  autocomplete="off"
                  placeholder={
                    provider === 'openai'
                      ? 'http://127.0.0.1:1455/auth/callback?code=…'
                      : 'URL またはコード'
                  }
                  bind:value={callbackUrl}
                  required={session.pending.prompt?.type !== 'text'}
                  readonly={busy}
                />
                {#if provider === 'openai'}
                  <Field.Description>
                    サインイン後に「接続できません」と表示されるページの URL
                    を、アドレスバーからコピーして貼り付けてください。
                  </Field.Description>
                {/if}
                <Field.Error message={callbackError} />
              </Field.Root>
            </li>
          </ol>
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant={device ? 'secondary' : 'primary'}
            disabled={finishDisabled}
          >
            {doneLabel}
          </Button>
          <Button variant="ghost" disabled={busy} onclick={cancel}>キャンセル</Button>
        </div>
      </CredentialRegistrationForm>
    {:else}
      <Button
        variant={secondary ? 'secondary' : 'primary'}
        disabled={session.starting || blocked || !readable}
        onclick={() => void begin()}
      >
        ログイン
      </Button>
    {/if}
  </Section.Content>
</Section.Root>
