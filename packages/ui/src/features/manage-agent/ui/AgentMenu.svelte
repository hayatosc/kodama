<script lang="ts">
  import Archive from '@lucide/svelte/icons/archive'
  import Pause from '@lucide/svelte/icons/pause'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Play from '@lucide/svelte/icons/play'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import Settings from '@lucide/svelte/icons/settings'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import { tick } from 'svelte'
  import { watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { issueOf } from '#shared/lib/validation.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import {
    MOVE_CONFIRMATION,
    MOVE_WORDS,
    confirms,
    movesOf,
    type LifecycleMove,
  } from '../model/agent.js'
  import { reportMove, reportRename } from '../model/lifecycle.js'
  import {
    DISPLAY_NAME_MAX_LENGTH,
    DisplayName,
    SLUG_MAX_LENGTH,
    Slug,
    changedName,
  } from '../model/name.js'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { Component } from 'svelte'

  let {
    menu,
    agents,
    onclose,
    onchanged,
    onsettings,
    triggerId,
  }: {
    menu: { agentId: string; x: number; y: number } | null
    agents: readonly AgentSummary[]
    onclose: () => void
    onchanged: (agentId: string) => Promise<void>
    onsettings?: (agentId: string) => void
    triggerId?: string | undefined
  } = $props()

  const MOVE_ICONS: Record<LifecycleMove, Component> = {
    pause: Pause,
    resume: Play,
    archive: Archive,
    restore: RotateCcw,
    delete: Trash2,
  }

  let panel: HTMLDivElement | undefined = $state()
  let confirming: { agent: AgentSummary; action: keyof typeof MOVE_CONFIRMATION } | undefined =
    $state()
  let renaming: AgentSummary | undefined = $state()
  let renameOpen = $state(false)
  let draftName = $state('')
  let draftSlug = $state('')
  let savingSession: number | undefined = $state(undefined)
  let renameSession = $state(0)
  const saving = $derived(savingSession === renameSession)
  let shownKey = ''
  let returnTo = ''

  const target = $derived(menu ? agents.find((agent) => agent.agentId === menu.agentId) : undefined)
  const actions = $derived.by((): LifecycleMove[] => {
    if (!target || target.kind !== 'working') return []
    return movesOf(target, agents)
  })
  const renameBase = $derived(
    renaming ? { displayName: renaming.displayName, slug: renaming.slug ?? '' } : undefined,
  )
  const renameFields = $derived(
    renameBase ? changedName(renameBase, { displayName: draftName, slug: draftSlug }) : {},
  )
  const displayNameError = $derived(issueOf(DisplayName, draftName))
  const slugError = $derived(draftSlug.trim() === '' ? undefined : issueOf(Slug, draftSlug))
  const canRename = $derived(
    Object.keys(renameFields).length > 0 && !displayNameError && !slugError,
  )

  const item = cn(
    'flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm select-none',
    'hover:bg-accent focus-visible:bg-accent focus-visible:-outline-offset-2 pointer-coarse:min-h-11',
  )

  function focusFirst(element: HTMLElement): void {
    element.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus({
      preventScroll: true,
    })
  }

  watch(
    () => ({ panel, menu, target }),
    ({ panel, menu, target }) => {
      const element = panel
      if (!element) return
      if (!menu || !target) {
        shownKey = ''
        if (element.matches(':popover-open')) element.hidePopover()
        return
      }
      element.style.left = `${menu.x}px`
      element.style.top = `${menu.y}px`
      if (!element.matches(':popover-open')) element.showPopover()
      const rect = element.getBoundingClientRect()
      element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8))}px`
      element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8))}px`
      const key = `${menu.agentId}:${menu.x}:${menu.y}`
      if (shownKey !== key) {
        shownKey = key
        void tick().then(() => focusFirst(element))
      }
    },
  )

  function focusRemembered(): void {
    const id = returnTo
    returnTo = ''
    if (!id) return
    void tick().then(() => document.getElementById(id)?.focus({ preventScroll: true }))
  }

  function closeMenu(returnFocus = false): void {
    if (returnFocus) {
      returnTo = triggerId ?? ''
      focusRemembered()
    }
    onclose()
  }

  function openSettings(agent: AgentSummary): void {
    closeMenu()
    onsettings?.(agent.agentId)
  }

  function startRename(agent: AgentSummary): void {
    renameSession += 1
    draftName = agent.displayName
    draftSlug = agent.slug ?? ''
    returnTo = triggerId ?? ''
    renaming = agent
    renameOpen = true
    closeMenu()
  }

  function choose(agent: AgentSummary, action: LifecycleMove): void {
    if (confirms(action)) {
      returnTo = triggerId ?? ''
      closeMenu()
      confirming = { agent, action }
      return
    }
    closeMenu(true)
    void reportMove(agent, action, onchanged)
  }

  function navigateMenu(event: KeyboardEvent): void {
    const element = panel
    if (!element) return
    if (event.key === 'Escape' || event.key === 'Tab') {
      closeMenu(true)
      return
    }
    const items = Array.from(element.querySelectorAll('[role="menuitem"]')).filter(
      (item): item is HTMLButtonElement => item instanceof HTMLButtonElement && !item.disabled,
    )
    if (items.length === 0) return
    const current =
      document.activeElement instanceof HTMLButtonElement
        ? items.indexOf(document.activeElement)
        : -1
    let next: number | undefined
    if (event.key === 'ArrowDown') next = (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next === undefined) return
    event.preventDefault()
    items[next]?.focus({ preventScroll: true })
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!renaming || saving || !canRename) return
    const target = renaming
    const session = renameSession
    savingSession = session
    try {
      const changed = await reportRename(target.agentId, renameFields, onchanged)
      if (session !== renameSession) return
      if (changed) {
        renameOpen = false
        renaming = undefined
      }
    } finally {
      if (savingSession === session) savingSession = undefined
    }
  }
</script>

<div
  bind:this={panel}
  popover="auto"
  data-slot="agent-menu"
  class="fixed inset-auto m-0 min-w-48 rounded-xl border bg-popover p-1 text-foreground shadow-lg"
  style="left: 0; top: 0;"
  ontoggle={(event) => {
    const element = event.currentTarget
    if (element instanceof HTMLElement && !element.matches(':popover-open') && menu) {
      shownKey = ''
      onclose()
    }
  }}
>
  {#if target}
    <div
      role="menu"
      tabindex="-1"
      aria-label={`${target.displayName} の操作`}
      class="flex flex-col outline-none"
      onkeydown={navigateMenu}
    >
      {#if onsettings}
        <button type="button" role="menuitem" class={item} onclick={() => openSettings(target)}>
          <Settings class="size-4 shrink-0" aria-hidden="true" strokeWidth={1.75} />
          設定を開く
        </button>
      {/if}
      <button type="button" role="menuitem" class={item} onclick={() => startRename(target)}>
        <Pencil class="size-4 shrink-0" aria-hidden="true" strokeWidth={1.75} />
        名前を変更
      </button>
      {#if actions.length > 0}
        <div role="separator" class="-mx-1 my-1 h-px bg-border"></div>
      {/if}
      {#each actions as action (action)}
        {const Icon = $derived(MOVE_ICONS[action])}
        <button
          type="button"
          role="menuitem"
          class={cn(
            item,
            action === 'delete' &&
              'text-destructive hover:bg-destructive/10 focus-visible:bg-destructive/10',
          )}
          onclick={() => choose(target, action)}
        >
          <Icon class="size-4 shrink-0" aria-hidden="true" strokeWidth={1.75} />
          {MOVE_WORDS[action]}
        </button>
      {/each}
    </div>
  {/if}
</div>

<AlertDialog.Root
  bind:open={
    () => confirming !== undefined,
    (next) => {
      if (next) return
      confirming = undefined
      focusRemembered()
    }
  }
>
  {#if confirming}
    {const action = $derived(confirming.action)}
    {const agent = $derived(confirming.agent)}
    <AlertDialog.Content>
      <AlertDialog.Header>
        <AlertDialog.Title>{agent.displayName} を{MOVE_WORDS[action]}しますか？</AlertDialog.Title>
        <AlertDialog.Description>{MOVE_CONFIRMATION[action]}</AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
        <AlertDialog.Action
          variant={action === 'delete' ? 'destructive' : 'primary'}
          onclick={() => void reportMove(agent, action, onchanged)}
        >
          {MOVE_WORDS[action]}
        </AlertDialog.Action>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  {/if}
</AlertDialog.Root>

<Dialog.Root
  bind:open={
    () => renameOpen,
    (next) => {
      renameOpen = next
      if (next) return
      renaming = undefined
      focusRemembered()
    }
  }
>
  {#if renaming}
    <Dialog.Content closeLabel="名前の変更を閉じる">
      <Dialog.Header>
        <Dialog.Title>名前を変更</Dialog.Title>
        <Dialog.Description>
          {renaming.displayName} の名前とスラッグを変更します。
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={submitRename}>
        <Field.Root invalid={displayNameError !== undefined}>
          <Field.Label>名前</Field.Label>
          <Input
            name="displayName"
            bind:value={draftName}
            required
            maxlength={DISPLAY_NAME_MAX_LENGTH}
            readonly={saving}
          />
          <Field.Error message={displayNameError} />
        </Field.Root>
        <Field.Root invalid={slugError !== undefined}>
          <Field.Label>スラッグ</Field.Label>
          <Input name="slug" bind:value={draftSlug} maxlength={SLUG_MAX_LENGTH} readonly={saving} />
          <Field.Description>空欄にするとスラッグを削除します</Field.Description>
          <Field.Error message={slugError} />
        </Field.Root>
        <Dialog.Footer>
          <Dialog.Close type="button">キャンセル</Dialog.Close>
          <Button type="submit" disabled={saving || !canRename}>
            {saving ? '変更中' : '変更'}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  {/if}
</Dialog.Root>
