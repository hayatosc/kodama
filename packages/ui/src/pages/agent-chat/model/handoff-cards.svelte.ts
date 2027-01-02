import { goto } from '$app/navigation'
import { resolve } from '$app/paths'
import { page } from '$app/state'
import { SvelteMap } from 'svelte/reactivity'
import { decodeAgentId } from '#entities/agent/index.js'
import { formatFailureReason } from '#shared/api/failure.js'
import { readAgain } from '#shared/api/query-refresh.js'
import { useMount, watch } from '#shared/lib/effects/index.js'
import {
  confirmHandoff,
  dismissHandoff,
  handoffDestination,
  retryHandoff,
  updateHandoff,
} from '#widgets/app-shell/index.js'
import { finishHandoffAction, mergeHandoffOverrides } from './handoff-confirm.js'
import type { HandoffDestination, HandoffView, WorkspaceSummary } from '@kodama/agents/protocol'

interface HandoffCardsInput {
  agentId: () => string
  requestId: () => string
  items: () => readonly HandoffView[]
  workspaces: () => readonly WorkspaceSummary[]
  onchanged: () => (() => void | Promise<void>) | undefined
}

export class HandoffCardsModel {
  editingKey = $state<string | undefined>()
  editingRevision = $state(0)
  name = $state('')
  instructions = $state('')
  memberIds = $state<string[]>([])
  readonly selectedChoices = $state<Record<string, { revision: number; id: string }>>({})
  busy = $state<string | undefined>()
  error = $state<string | undefined>()
  overrides = $state<Record<string, HandoffView>>({})

  readonly input: HandoffCardsInput

  get displayItems(): HandoffView[] {
    return mergeHandoffOverrides(
      this.input.agentId(),
      this.input.requestId(),
      this.input.items(),
      this.overrides,
    )
  }

  get candidateIds(): string[] {
    return this.displayItems.flatMap((item) =>
      item.state === 'proposed' ? item.candidateWorkspaceIds : [],
    )
  }

  get destinations(): Map<string, ReturnType<typeof handoffDestination>> {
    return new Map([...new Set(this.candidateIds)].map((id) => [id, handoffDestination(id)]))
  }

  #active = true
  readonly #requestedRevisions = new SvelteMap<string, number>()

  constructor(input: HandoffCardsInput) {
    this.input = input
    useMount(() => () => {
      this.#active = false
    })
    watch(
      () =>
        this.input.workspaces().filter((room) => {
          const details = this.destinations.get(room.workspaceId)?.current
          return details && room.revision > details.revision
        }),
      (stale) => {
        for (const { workspaceId, revision } of stale) {
          const query = this.destinations.get(workspaceId)
          if (!query || this.#requestedRevisions.get(workspaceId) === revision) continue
          this.#requestedRevisions.set(workspaceId, revision)
          void readAgain(query)
        }
      },
    )
  }

  workspaceInfo(id: string | undefined): HandoffDestination | undefined {
    if (id === undefined) return undefined
    const details = this.destinations.get(id)?.current
    const live = this.input.workspaces().find((workspace) => workspace.workspaceId === id)
    if (!live || (details && details.revision >= live.revision)) return details ?? undefined
    return {
      workspaceId: id,
      revision: live.revision,
      name: live.name,
      instructions: details?.instructions ?? '',
      memberIds: live.members.map((member) => member.agentId),
      updatedAt: live.updatedAt,
    }
  }

  workspaceName(id: string | undefined): string {
    return this.workspaceInfo(id)?.name ?? 'ワークスペース'
  }

  startEdit(item: HandoffView): void {
    this.editingKey = item.handoffKey
    this.editingRevision = item.revision
    this.name = item.newWorkspace?.name ?? ''
    this.instructions = item.newWorkspace?.instructions ?? ''
    this.memberIds = [...(item.newWorkspace?.memberIds ?? [])]
    this.error = undefined
  }

  draftIsStale(item: HandoffView): boolean {
    return this.editingKey === item.handoffKey && this.editingRevision !== item.revision
  }

  cancelEdit(): void {
    this.editingKey = undefined
    this.error = undefined
  }

  toggleMember(id: string): void {
    this.memberIds = this.memberIds.includes(id)
      ? this.memberIds.filter((item) => item !== id)
      : [...this.memberIds, id]
  }

  linkWorkspaceId(link: string): string {
    const url = new URL(link, 'http://local')
    return url.pathname.split('/').filter(Boolean).at(-1) ?? ''
  }

  linkMessageId(link: string): string | undefined {
    return new URL(link, 'http://local').searchParams.get('message') ?? undefined
  }

  async navigateDestination(link: string): Promise<void> {
    const workspaceId = this.linkWorkspaceId(link)
    const messageId = this.linkMessageId(link)
    if (messageId !== undefined) {
      await goto(
        resolve(`/(app)/workspaces/[workspaceId]?message=${encodeURIComponent(messageId)}`, {
          workspaceId,
        }),
        { reset: false },
      )
      return
    }
    await goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
  }

  #sameSourcePath(): boolean {
    if (page.params.id !== undefined) return decodeAgentId(page.params.id) === this.input.agentId()
    return page.url.pathname === '/' && this.input.agentId() !== ''
  }

  #stillOnConversation(): boolean {
    return this.#active && this.#sameSourcePath()
  }

  choiceFor(item: HandoffView): string | undefined {
    const local = this.selectedChoices[item.handoffKey]
    if (local?.revision === item.revision && item.candidateWorkspaceIds.includes(local.id))
      return local.id
    return (
      item.selectedWorkspaceId ??
      (item.candidateWorkspaceIds.length === 1 ? item.candidateWorkspaceIds[0] : undefined)
    )
  }

  async refresh(): Promise<void> {
    const tasks: Promise<unknown>[] = []
    const onchanged = this.input.onchanged()
    if (onchanged !== undefined) tasks.push(Promise.resolve().then(() => onchanged()))
    for (const query of this.destinations.values()) tasks.push(query.refresh())
    await Promise.allSettled(tasks)
  }

  #remember(view: HandoffView): void {
    if (
      view.sourceAgentId !== this.input.agentId() ||
      view.sourceRequestId !== this.input.requestId()
    )
      return
    this.overrides = { ...this.overrides, [view.handoffKey]: view }
  }

  async saveAndConfirm(item: HandoffView): Promise<void> {
    this.busy = item.handoffKey
    this.error = undefined
    const editing = this.editingKey === item.handoffKey
    try {
      const choice = item.newWorkspace !== undefined ? undefined : this.choiceFor(item)
      if (item.newWorkspace === undefined && choice === undefined) {
        throw new Error('続けるワークスペースを選択してください')
      }
      let revision = item.revision
      if (editing && item.newWorkspace) {
        const newWorkspace = {
          name: this.name.trim(),
          instructions: this.instructions.trim(),
          memberIds: this.memberIds,
        }
        if (!newWorkspace.name) throw new Error('ワークスペース名を入力してください')
        if (
          newWorkspace.name !== item.newWorkspace.name ||
          newWorkspace.instructions !== (item.newWorkspace.instructions ?? '') ||
          JSON.stringify(this.memberIds) !== JSON.stringify(item.newWorkspace.memberIds)
        ) {
          const updated = await updateHandoff({
            handoffKey: item.handoffKey,
            expectedRevision: revision,
            newWorkspace,
          })
          revision = updated.revision
          this.editingRevision = updated.revision
          this.#remember(updated)
        }
      }
      const confirmed = await confirmHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: revision,
        ...(item.newWorkspace === undefined && choice !== undefined
          ? { selectedWorkspaceId: choice }
          : {}),
      })
      this.#remember(confirmed)
      this.editingKey = undefined
      await finishHandoffAction({
        confirmed,
        agentId: this.input.agentId(),
        requestId: this.input.requestId(),
        stillOnConversation: () => this.#stillOnConversation(),
        navigate: (link) => this.navigateDestination(link),
        refresh: () => this.refresh(),
      })
    } catch (failure) {
      this.error = formatFailureReason(failure)
      void this.refresh()
    } finally {
      this.busy = undefined
    }
  }

  async dismiss(item: HandoffView): Promise<void> {
    this.busy = item.handoffKey
    this.error = undefined
    try {
      const dismissed = await dismissHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: item.revision,
      })
      this.#remember(dismissed)
      if (this.editingKey === item.handoffKey) this.cancelEdit()
      void this.refresh()
    } catch (failure) {
      this.error = formatFailureReason(failure)
      void this.refresh()
    } finally {
      this.busy = undefined
    }
  }

  async retry(item: HandoffView): Promise<void> {
    this.busy = item.handoffKey
    this.error = undefined
    try {
      const next = await retryHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: item.revision,
      })
      this.#remember(next)
      await finishHandoffAction({
        confirmed: next,
        agentId: this.input.agentId(),
        requestId: this.input.requestId(),
        stillOnConversation: () => this.#stillOnConversation(),
        navigate: (link) => this.navigateDestination(link),
        refresh: () => this.refresh(),
      })
    } catch (failure) {
      this.error = formatFailureReason(failure)
      void this.refresh()
    } finally {
      this.busy = undefined
    }
  }

  openReceipt(item: HandoffView): void {
    if (item.destinationLink === undefined) return
    void this.navigateDestination(item.destinationLink)
  }
}
