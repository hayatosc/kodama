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
  import { held } from '#shared/lib/held.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Toaster } from '#shared/ui/toast/index.js'
  import { createConfigDrafts } from '../model/config-drafts.svelte.js'
  import { createListNavigation } from '../model/list-navigation.svelte.js'
  import { createServerDrafts } from '../model/mcp-server-edits.js'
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
  import { panels } from './panels.js'
  import SettingsPanel from './SettingsPanel.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { Component } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    workspaceSaves = 0,
    observedAgents,
    onregistrychange,
    oncredentialchange,
    onconfigchange,
    oncreatefirst,
  }: {
    workspaceSaves?: number
    observedAgents?: readonly AgentSummary[] | undefined
    onregistrychange?: () => void
    oncredentialchange?: () => void
    onconfigchange?: (id: string) => void
    oncreatefirst?: (() => void) | undefined
  } = $props()

  const lists = createListNavigation()
  const configDraft = createConfigDrafts()
  const serverDraft = createServerDrafts()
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
  const lastRoute = held<SettingsRoute | undefined>(() => route, undefined)
  const place = $derived(lastRoute.current)
  const section = $derived(place?.section ?? (wide.current ? SECTIONS[0] : undefined))
  const agentId = $derived(place?.section === 'agents' ? place.agentId : undefined)
  const providerId = $derived(place?.section === 'credentials' ? place.provider : undefined)
  const serverId = $derived(place?.section === 'mcp' ? place.serverId : undefined)
  const titleId = $props.id()
  const parent = $derived.by((): { label: string; route: SettingsRoute; item?: string } => {
    if (agentId)
      return { label: 'エージェントの一覧へ戻る', route: { section: 'agents' }, item: agentId }
    if (providerId)
      return { label: '認証情報の一覧へ戻る', route: { section: 'credentials' }, item: providerId }
    if (serverId)
      return { label: 'MCP サーバーの一覧へ戻る', route: { section: 'mcp' }, item: serverId }
    return { label: '設定の項目へ戻る', route: {} }
  })

  let content: HTMLDivElement | undefined
  let heading = $state<HTMLHeadingElement>()
  const menu: Partial<Record<Section, HTMLButtonElement | null>> = {}
  let previous: { hash: string; section: Section | undefined; item: string | undefined } | undefined
  watch(
    () => route && settingsHash(route),
    (hash) => {
      leaving = false
      const from = previous
      if (!hash) {
        previous = undefined
        lists.reset()
        return
      }
      previous = { hash, section, item: parent.item }
      if (from?.hash === hash) return
      content?.scrollTo({ top: 0 })
      if (!from) return
      if (!section && from.section) menu[from.section]?.focus()
      else heading?.focus({ preventScroll: true })
      lists.returnTo(from.section === section && !parent.item ? from.item : undefined)
    },
  )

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

  let leaving = false

  function close(): void {
    if (leaving) return
    leaving = true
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
        'flex w-full shrink-0 scrollbar-thin flex-col gap-1 overflow-y-auto overscroll-contain bg-sidebar p-3 md:w-56 md:border-e',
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
              bind:ref={() => menu[item] ?? null, (element) => (menu[item] = element)}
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
        <Button
          variant="ghost"
          size="icon"
          class={parent.item ? undefined : 'md:hidden'}
          aria-label={parent.label}
          onclick={() => show(parent.route)}
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
        </Button>
        {#if section}
          <h3 bind:this={heading} id={titleId} tabindex="-1" class="type-lg truncate font-semibold">
            {SECTION_WORDS[section]}
          </h3>
        {/if}
      </header>
      <div
        bind:this={content}
        class="relative min-h-0 min-w-0 flex-1 scrollbar-thin overflow-y-auto overscroll-contain p-4 md:p-6"
      >
        {#if open && section === 'credentials' && oncreatefirst}
          <Callout.Root role="status" class="mb-6">
            <Callout.Title>準備ができました</Callout.Title>
            <Callout.Description>
              <Button
                size="sm"
                onclick={() => {
                  oncreatefirst()
                  close()
                }}
              >
                最初のエージェントを作成
              </Button>
            </Callout.Description>
          </Callout.Root>
        {/if}
        {#if place}
          {#if agentId}
            {#key agentId}
              <SettingsPanel load={panels.agent}>
                {#snippet children(Panel)}
                  <Panel
                    {agentId}
                    {configDraft}
                    onconfigsettled={configSettled}
                    onchanged={agentChanged}
                  />
                {/snippet}
              </SettingsPanel>
            {/key}
          {:else if section === 'agents'}
            <SettingsPanel load={panels.agents}>
              {#snippet children(Panel)}
                <Panel
                  {lists}
                  onchanged={agentChanged}
                  onopen={(id) => show({ section: 'agents', agentId: id })}
                />
              {/snippet}
            </SettingsPanel>
          {:else if providerId && open}
            {#key providerId}
              <SettingsPanel load={panels.provider}>
                {#snippet children(Panel)}
                  <Panel
                    provider={providerId}
                    {session}
                    {registrationId}
                    onsettled={credentialSettled}
                  />
                {/snippet}
              </SettingsPanel>
            {/key}
          {:else if section === 'credentials' && open}
            <SettingsPanel load={panels.credentials}>
              {#snippet children(Panel)}
                <Panel
                  {lists}
                  {registrationId}
                  onsettled={credentialSettled}
                  onopen={(id) => show({ section: 'credentials', provider: id })}
                />
              {/snippet}
            </SettingsPanel>
          {:else if serverId && open}
            {#key serverId}
              <SettingsPanel load={panels.server}>
                {#snippet children(Panel)}
                  <Panel
                    {serverId}
                    {serverDraft}
                    onchanged={mcpSettled}
                    ondeleted={() => show({ section: 'mcp' })}
                  />
                {/snippet}
              </SettingsPanel>
            {/key}
          {:else if section === 'mcp' && open}
            <SettingsPanel load={panels.mcp}>
              {#snippet children(Panel)}
                <Panel
                  {lists}
                  onchanged={mcpSettled}
                  onopen={(id) => show({ section: 'mcp', serverId: id })}
                />
              {/snippet}
            </SettingsPanel>
          {:else if section === 'usage'}
            <SettingsPanel load={panels.usage}>
              {#snippet children(Panel)}
                <Panel visible={open} />
              {/snippet}
            </SettingsPanel>
          {:else if section === 'audit'}
            <SettingsPanel load={panels.audit}>
              {#snippet children(Panel)}
                <Panel visibleRevision={open ? workspaceSaves + settingsWrites : undefined} />
              {/snippet}
            </SettingsPanel>
          {:else if section === 'consistency'}
            <SettingsPanel load={panels.consistency}>
              {#snippet children(Panel)}
                <Panel onsettled={consistencySettled} />
              {/snippet}
            </SettingsPanel>
          {/if}
        {/if}
      </div>
    </section>
    <Toaster />
  </Dialog.Content>
</Dialog.Root>
