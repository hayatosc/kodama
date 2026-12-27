<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Provider, Secret } from '../model/inputs.js'
  import { submitCredentialRegistration } from '../model/register-credential.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import type { createRegistrationIds } from '../model/registration-ids.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  let {
    provider,
    providerLabel,
    credentials,
    readable,
    registrationId,
    onsettled,
  }: {
    provider?: string
    providerLabel: (id: string) => string
    credentials: readonly CredentialMetadata[]
    readable: boolean
    registrationId: ReturnType<typeof createRegistrationIds>
    onsettled: () => void
  } = $props()

  let customId = $state('')
  let secret = $state('')
  let secretInput = $state<HTMLInputElement | null>(null)
  let registering = $state(false)

  const id = $derived(provider ?? customId.trim())
  const current = $derived(credentials.find((item) => item.provider === id))
  const providerError = $derived(id ? issueOf(Provider, id) : undefined)
  const secretError = $derived(secret ? issueOf(Secret, secret) : undefined)
  const disabled = $derived(
    !readable ||
      registering ||
      !id ||
      providerError !== undefined ||
      !secret ||
      secretError !== undefined,
  )

  async function register(expectedCredentialId: string | null): Promise<void> {
    registering = true
    try {
      await submitCredentialRegistration({
        provider: id,
        secret,
        expectedCredentialId,
        registrationId,
        onRegistered: () => {
          secret = ''
          customId = ''
          secretInput?.form?.reset()
        },
        onSettled: onsettled,
      })
    } finally {
      registering = false
    }
  }
</script>

<CredentialRegistrationForm
  class="@container"
  {current}
  providerLabel={providerLabel(id)}
  {disabled}
  onregister={register}
>
  <div
    class={cn(
      'grid grid-cols-1 gap-4 @xl:gap-y-1.5',
      provider === undefined ? 'pb-3 @xl:grid-cols-[1fr_1fr_auto]' : '@xl:grid-cols-[1fr_auto]',
    )}
  >
    {#if provider === undefined}
      <Field.Root
        class="@xl:row-span-3 @xl:grid @xl:grid-rows-subgrid"
        invalid={providerError !== undefined}
      >
        <Field.Label>提供元</Field.Label>
        <Input name="provider" bind:value={customId} required readonly={registering} />
        <Field.Error message={providerError} />
      </Field.Root>
    {:else}
      <input type="hidden" name="provider" value={provider} />
    {/if}
    <Field.Root
      class="@xl:row-span-3 @xl:grid @xl:grid-rows-subgrid"
      invalid={secretError !== undefined}
    >
      <Field.Label>キー</Field.Label>
      <Input
        name="secret"
        bind:ref={secretInput}
        type="password"
        autocomplete="off"
        bind:value={secret}
        required
        readonly={registering}
      />
      <Field.Error message={secretError} />
    </Field.Root>
    <Button type="submit" class="@xl:-col-start-2 @xl:row-start-2" {disabled}>
      {registering ? '登録中…' : current ? 'API キーで置き換える' : '登録'}
    </Button>
  </div>
</CredentialRegistrationForm>
