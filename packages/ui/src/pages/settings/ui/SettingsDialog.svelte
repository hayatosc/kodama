<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Bot from '@lucide/svelte/icons/bot'
  import ChartColumn from '@lucide/svelte/icons/chart-column'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import KeyRound from '@lucide/svelte/icons/key-round'
  import Plug from '@lucide/svelte/icons/plug'
  import ScrollText from '@lucide/svelte/icons/scroll-text'
  import ShieldCheck from '@lucide/svelte/icons/shield-check'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    parseSettingsHash,
    SECTIONS,
    settingsHash,
    type Section,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/last-value.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import { createConfigDrafts } from '../../../widgets/settings-sections/agents/drafts.svelte.js'
  import { registryRevision } from '../../../widgets/settings-sections/agents/revision.js'
  import { createSubscriptionLogin } from '../../../widgets/settings-sections/credentials/subscription-login.svelte.js'
  import { createRegistrationIds } from '../../../widgets/settings-sections/mcp/registration-ids.js'
  import { SECTION_WORDS } from '../../../widgets/settings-sections/model/sections.js'
  import {
    configReads,
    consistencyReads,
    credentialReads,
    mcpCatalogReads,
    mcpDetailReads,
    readChangedAgent,
    registryReads,
  } from '../../../widgets/settings-sections/model/settings-reads.js'
  import ReadFailed from '../../../widgets/settings-sections/ui/ReadFailed.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { Component } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    workspaceSaves = 0,
    observedAgents,
    onregistrychange,
    oncredentialchange,
    onconfigchange,
  }: {
    workspaceSaves?: number
    observedAgents?: readonly AgentSummary[] | undefined
    onregistrychange?: () => void
    oncredentialchange?: () => void
    onconfigchange?: (id: string) => void
  } = $props()

  const configDraft = createConfigDrafts()
  const session = createSubscriptionLogin()
  const registrationId = createRegistrationIds()
  let panelAttempt = $state(0)
  let settingsWrites = $state(0)
  function agentChanged(id: string): Promise<void> {
    settingsWrites++
    onregistrychange?.()
    return readChangedAgent(id)
  }
  function configSettled(id: string): Promise<void> {
    onconfigchange?.(id)
    return agentChanged(id)
  }
  async function consistencySettled(): Promise<void> {
    settingsWrites++
    onregistrychange?.()
    await Promise.all([consistencyReads.refresh(), registryReads.refresh()])
  }
  function credentialSettled(): void {
    settingsWrites++
    void credentialReads.refresh()
    oncredentialchange?.()
  }
  function mcpSettled(): Promise<void> {
    settingsWrites++
    onregistrychange?.()
    return Promise.all([mcpCatalogReads.refresh(), registryReads.refresh()]).then(() => undefined)
  }

  const ICONS: Record<Section, Component> = {
    agents: Bot,
    credentials: KeyRound,
    mcp: Plug,
    usage: ChartColumn,
    audit: ScrollText,
    consistency: ShieldCheck,
  }

  const wide = new MediaQuery('min-width: 48rem')

  const route = $derived(parseSettingsHash(page.url.hash))
  const open = $derived(route !== undefined)
  const lastRoute = held<SettingsRoute | undefined>(() => route, undefined)
  const place = $derived(lastRoute.current)
  const section = $derived(place?.section ?? (wide.current ? SECTIONS[0] : undefined))
  const agentId = $derived(place?.section === 'agents' ? place.agentId : undefined)
  const providerId = $derived(place?.section === 'credentials' ? place.provider : undefined)
  const serverId = $derived(place?.section === 'mcp' ? place.serverId : undefined)
  const titleId = $props.id()

  const registry = $derived(
    open ? registryRevision(workspaceSaves, observedAgents ?? []) : undefined,
  )
  watch(
    () => registry,
    (revision) => {
      if (revision !== undefined) void registryReads.refresh()
    },
  )
  const observed = $derived(
    open && agentId ? observedAgents?.find((row) => row.agentId === agentId) : undefined,
  )
  const detailRevision = $derived(
    open && agentId ? registryRevision(workspaceSaves, [observed]) : undefined,
  )
  watch(
    () => (detailRevision !== undefined ? agentId : undefined),
    (id) => {
      if (id) void configReads.refresh(id)
    },
  )

  watch(
    () => (open ? section : undefined),
    (current) => {
      if (current === 'credentials') void credentialReads.refresh()
      if (current === 'mcp') void mcpCatalogReads.refresh()
      if (current === 'consistency') void consistencyReads.refresh()
    },
  )
  watch(
    () => (open ? serverId : undefined),
    (id) => {
      if (id) void mcpDetailReads.refresh(id)
    },
  )

  const closeNestedDialogs: Attachment<HTMLDialogElement> = (element) => {
    if (open) return
    for (const nested of element.querySelectorAll<HTMLDialogElement>('dialog[open]')) nested.close()
  }

  function show(next: SettingsRoute): void {
    const hash = settingsHash(next)
    void goto(
      page.route.id === '/(app)/agents/[id]' && page.params.id
        ? resolve(`/(app)/agents/[id]${hash}`, { id: page.params.id })
        : resolve(hash),
      {
        reset: false,
        replace: true,
        state: page.state,
        persistState: true,
      },
    )
  }

  function close(): void {
    if (page.state.settingsOpened) {
      history.back()
      return
    }
    void goto(
      page.route.id === '/(app)/agents/[id]' && page.params.id
        ? resolve('/(app)/agents/[id]', { id: page.params.id })
        : resolve('/(app)'),
      { replace: true, reset: false, state: {} },
    )
  }

  const navItem = cn(
    'h-10 w-full justify-start gap-3 rounded-lg px-3 font-normal',
    'aria-current:bg-muted aria-current:font-semibold',
  )
</script>

<Dialog.Root
  bind:open={
    () => open,
    (next) => {
      if (!next && open) close()
    }
  }
>
  <Dialog.Content
    presentation="large"
    class="open:flex-row"
    closeLabel="設定を閉じる"
    {@attach closeNestedDialogs}
  >
    <nav
      aria-label="設定の項目"
      class={cn(
        'flex w-full shrink-0 flex-col gap-1 overflow-y-auto bg-sidebar p-3 md:w-56 md:border-e',
        section !== undefined && 'max-md:hidden',
      )}
    >
      <Dialog.Title class="px-3 pt-1 pb-3 font-semibold">設定</Dialog.Title>
      <ul class="flex flex-col gap-1">
        {#each SECTIONS as item (item)}
          {const Icon = $derived(ICONS[item])}
          <li>
            <Button
              variant="ghost"
              class={navItem}
              aria-current={item === section ? 'true' : undefined}
              autofocus={item === section}
              onclick={() => show({ section: item })}
            >
              <Icon class="size-4 shrink-0" aria-hidden="true" strokeWidth={1.75} />
              <span class="flex-1 text-start">{SECTION_WORDS[item]}</span>
              <ChevronRight
                class="size-4 text-muted-foreground md:hidden"
                aria-hidden="true"
                strokeWidth={1.75}
              />
            </Button>
          </li>
        {/each}
      </ul>
    </nav>

    <section
      aria-labelledby={section ? titleId : undefined}
      class={cn('flex min-w-0 flex-1 flex-col', section === undefined && 'max-md:hidden')}
    >
      <header class="flex h-14 shrink-0 items-center gap-2 border-b ps-3 pe-14 md:ps-6">
        {#if agentId}
          <Button
            variant="ghost"
            size="icon"
            aria-label="エージェントの一覧へ戻る"
            onclick={() => show({ section: 'agents' })}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {:else if providerId}
          <Button
            variant="ghost"
            size="icon"
            aria-label="認証情報の一覧へ戻る"
            onclick={() => show({ section: 'credentials' })}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {:else if serverId}
          <Button
            variant="ghost"
            size="icon"
            aria-label="MCP サーバーの一覧へ戻る"
            onclick={() => show({ section: 'mcp' })}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {:else}
          <Button
            variant="ghost"
            size="icon"
            class="md:hidden"
            aria-label="設定の項目へ戻る"
            onclick={() => show({})}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {/if}
        {#if section}
          <h3 id={titleId} class="type-lg truncate font-semibold">{SECTION_WORDS[section]}</h3>
        {/if}
      </header>
      <div class="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 md:p-6">
        {#if place}
          {#key panelAttempt}
            {#await import('./panels.js')}
              <p role="status" class="text-sm text-muted-foreground">読み込み中…</p>
            {:then panels}
              {#if agentId}
                {#key agentId}
                  <panels.AgentDetail
                    {agentId}
                    {configDraft}
                    onconfigsettled={configSettled}
                    onchanged={agentChanged}
                  />
                {/key}
              {:else if section === 'agents'}
                <panels.AgentsPanel
                  onchanged={agentChanged}
                  onopen={(id) => show({ section: 'agents', agentId: id })}
                />
              {:else if providerId && open}
                {#key providerId}
                  <panels.ProviderDetail
                    provider={providerId}
                    {session}
                    {registrationId}
                    onsettled={credentialSettled}
                  />
                {/key}
              {:else if section === 'credentials' && open}
                <panels.CredentialsPanel
                  {registrationId}
                  onsettled={credentialSettled}
                  onopen={(id) => show({ section: 'credentials', provider: id })}
                />
              {:else if serverId && open}
                {#key serverId}
                  <panels.McpServerDetail
                    {serverId}
                    onchanged={mcpSettled}
                    ondeleted={() => show({ section: 'mcp' })}
                  />
                {/key}
              {:else if section === 'mcp' && open}
                <panels.McpPanel
                  onchanged={mcpSettled}
                  onopen={(id) => show({ section: 'mcp', serverId: id })}
                />
              {:else if section === 'usage'}
                <panels.UsagePanel visible={open} />
              {:else if section === 'audit'}
                <panels.AuditPanel
                  visibleRevision={open ? workspaceSaves + settingsWrites : undefined}
                />
              {:else if section === 'consistency'}
                <panels.ConsistencyPanel onsettled={consistencySettled} />
              {/if}
            {:catch error}
              <ReadFailed
                title="設定画面を読み込めませんでした"
                {error}
                onretry={() => panelAttempt++}
              />
            {/await}
          {/key}
        {/if}
      </div>
    </section>
    <Toaster />
  </Dialog.Content>
</Dialog.Root>
