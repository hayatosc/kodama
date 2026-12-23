<script lang="ts">
  import Archive from '@lucide/svelte/icons/archive'
  import Pause from '@lucide/svelte/icons/pause'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Play from '@lucide/svelte/icons/play'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import Settings from '@lucide/svelte/icons/settings'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { watch } from '#shared/lib/effects/index.js'
  import { placeByTrigger, placePopoverAt } from '#shared/lib/top-layer.js'
  import { cn } from '#shared/lib/utils.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import {
    type MOVE_CONFIRMATION,
    MOVE_WORDS,
    confirms,
    movesOf,
    type LifecycleMove,
  } from '../model/agent.js'
  import { reportMove, reportRename } from '../model/lifecycle.js'
  import { DISPLAY_NAME_MAX_LENGTH, DisplayName, changedName } from '../model/name.js'
  import AgentMoveDialog from './AgentMoveDialog.svelte'
  import type { AgentMenuTarget } from './agent-menu.js'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { Component } from 'svelte'

  let {
    menu,
    agents,
    losesNothing = () => false,
    onclose,
    onchanged,
    onsettings,
  }: {
    menu: AgentMenuTarget | null
    agents: readonly AgentSummary[]
    losesNothing?: (agentId: string) => boolean
    onclose: () => void
    onchanged: (agentId: string) => Promise<void>
    onsettings?: (agentId: string) => void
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
  let savingSession: number | undefined = $state(undefined)
  let renameSession = $state(0)
  const saving = $derived(savingSession === renameSession)
  let shown: AgentMenuTarget | null = null
  let returnTo: HTMLElement | undefined

  const target = $derived(menu ? agents.find((agent) => agent.agentId === menu.agentId) : undefined)
  const actions = $derived.by((): LifecycleMove[] => {
    if (!target || target.kind !== 'working') return []
    return movesOf(target, agents)
  })
  const displayNameError = $derived(issueOf(DisplayName, draftName))
  const nextName = $derived(changedName(renaming?.displayName, draftName))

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
        shown = null
        if (element.matches(':popover-open')) element.hidePopover()
        return
      }
      if (!element.matches(':popover-open')) element.showPopover()
      const align = () => placeByTrigger(element, menu.trigger, 'below-start')
      if (shown !== menu) {
        if (menu.point) placePopoverAt(element, menu.point.x, menu.point.y)
        else align()
        shown = menu
        void tick().then(() => focusFirst(element))
      }
      const stopResize = on(window, 'resize', align)
      const stopScroll = on(
        document,
        'scroll',
        (event) => {
          if (event.target instanceof Node && event.target.contains(menu.trigger)) onclose()
        },
        { capture: true },
      )
      return () => {
        stopResize()
        stopScroll()
      }
    },
  )

  function focusRemembered(): void {
    const trigger = returnTo
    returnTo = undefined
    if (trigger) void tick().then(() => trigger.focus({ preventScroll: true }))
  }

  function closeMenu(returnFocus = false): void {
    if (returnFocus) {
      returnTo = menu?.trigger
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
    returnTo = menu?.trigger
    renaming = agent
    renameOpen = true
    closeMenu()
  }

  function choose(agent: AgentSummary, action: LifecycleMove): void {
    if (confirms(action) && (action === 'delete' || !losesNothing(agent.agentId))) {
      returnTo = menu?.trigger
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
    if (!renaming || saving || !nextName || displayNameError) return
    const target = renaming
    const session = renameSession
    savingSession = session
    try {
      const changed = await reportRename(target.agentId, { displayName: nextName }, onchanged)
      if (session !== renameSession) return
      if (changed) {
        renameOpen = false
        renaming = undefined
        focusRemembered()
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
  class="fixed inset-auto m-0 max-h-[calc(var(--safe-height)-1rem)] min-w-48 scrollbar-thin overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 text-foreground shadow-lg"
  style="left: 0; top: 0;"
  ontoggle={(event) => {
    const element = event.currentTarget
    if (element instanceof HTMLElement && !element.matches(':popover-open') && menu) {
      shown = null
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

{#if confirming}
  <AgentMoveDialog
    {...confirming}
    {onchanged}
    onclose={() => {
      confirming = undefined
      focusRemembered()
    }}
  />
{/if}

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
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={submitRename}>
        <Field.Root invalid={displayNameError !== undefined}>
          <Field.Label>名前</Field.Label>
          <Input
            name="displayName"
            autocomplete="off"
            autofocus
            bind:value={draftName}
            required
            maxlength={DISPLAY_NAME_MAX_LENGTH}
            readonly={saving}
          />
          <Field.Error message={displayNameError} />
        </Field.Root>
        <Dialog.Footer>
          <Dialog.Close type="button">キャンセル</Dialog.Close>
          <Button type="submit" disabled={saving || !nextName || !!displayNameError}>
            {saving ? '変更中' : '変更'}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  {/if}
</Dialog.Root>
