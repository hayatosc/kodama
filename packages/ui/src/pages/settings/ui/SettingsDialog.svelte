<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import {
    ArrowLeft,
    Bot,
    ChartColumn,
    ChevronRight,
    KeyRound,
    Plug,
    ScrollText,
    ShieldCheck,
  } from '@lucide/svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    parseSettingsHash,
    SECTIONS,
    settingsHash,
    type Section,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import { createConfigDrafts } from '../model/config-drafts.svelte.js'
  import { createRegistrationIds } from '../model/registration-ids.js'
  import { registryRevision } from '../model/revision.js'
  import { SECTION_WORDS } from '../model/sections.js'
  import {
    configReads,
    consistencyReads,
    credentialReads,
    mcpCatalogReads,
    mcpDetailReads,
    readChangedAgent,
    registryReads,
  } from '../model/settings-reads.js'
  import { createSubscriptionLogin } from '../model/subscription-login.svelte.js'
  import AgentDetail from './AgentDetail.svelte'
  import AgentsPanel from './AgentsPanel.svelte'
  import AuditPanel from './AuditPanel.svelte'
  import ConsistencyPanel from './ConsistencyPanel.svelte'
  import CredentialsPanel from './CredentialsPanel.svelte'
  import McpPanel from './McpPanel.svelte'
  import McpServerDetail from './McpServerDetail.svelte'
  import ProviderDetail from './ProviderDetail.svelte'
  import UsagePanel from './UsagePanel.svelte'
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
  let last: SettingsRoute | undefined = $state.raw()
  watch(
    () => route,
    (next) => {
      if (next) last = next
    },
  )
  const place = $derived(route ?? last)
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
      page.route.id === '/(workspace)/agents/[id]' && page.params.id
        ? resolve(`/(workspace)/agents/[id]${hash}`, { id: page.params.id })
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
      page.route.id === '/(workspace)/agents/[id]' && page.params.id
        ? resolve('/(workspace)/agents/[id]', { id: page.params.id })
        : resolve('/(workspace)'),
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
          {@const Icon = ICONS[item]}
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
          {#if agentId}
            {#key agentId}
              <AgentDetail
                {agentId}
                {configDraft}
                onconfigsettled={configSettled}
                onchanged={agentChanged}
              />
            {/key}
          {:else if section === 'agents'}
            <AgentsPanel
              onchanged={agentChanged}
              onopen={(id) => show({ section: 'agents', agentId: id })}
            />
          {:else if providerId && open}
            {#key providerId}
              <ProviderDetail
                provider={providerId}
                {session}
                {registrationId}
                onsettled={credentialSettled}
              />
            {/key}
          {:else if section === 'credentials' && open}
            <CredentialsPanel
              {registrationId}
              onsettled={credentialSettled}
              onopen={(id) => show({ section: 'credentials', provider: id })}
            />
          {:else if serverId && open}
            {#key serverId}
              <McpServerDetail
                {serverId}
                onchanged={mcpSettled}
                ondeleted={() => show({ section: 'mcp' })}
              />
            {/key}
          {:else if section === 'mcp' && open}
            <McpPanel
              onchanged={mcpSettled}
              onopen={(id) => show({ section: 'mcp', serverId: id })}
            />
          {:else if section === 'usage'}
            <UsagePanel visible={open} />
          {:else if section === 'audit'}
            <AuditPanel visibleRevision={open ? workspaceSaves + settingsWrites : undefined} />
          {:else if section === 'consistency'}
            <ConsistencyPanel onsettled={consistencySettled} />
          {/if}
        {/if}
      </div>
    </section>
    <Toaster />
  </Dialog.Content>
</Dialog.Root>
