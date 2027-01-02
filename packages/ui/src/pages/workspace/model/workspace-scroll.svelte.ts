import { tick } from 'svelte'
import { on } from 'svelte/events'
import { useMount, watch } from '#shared/lib/effects/index.js'
import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
import type { WorkspaceView } from '@kodama/agents/protocol'
import type { Attachment } from 'svelte/attachments'

type WorkspaceRoom = ReturnType<typeof createWorkspaceRoomState>

interface WorkspaceScrollDeps {
  workspaceId: () => string
  room: () => WorkspaceRoom
  workspace: () => WorkspaceView | undefined
  targetMessageId: () => string | undefined
  fileOnly: () => boolean
  isDisposed: () => boolean
}

export class WorkspaceScrollState {
  readonly #deps: WorkspaceScrollDeps
  scroller: HTMLElement | undefined
  followingLatest = $state(true)
  documentVisible = $state(
    typeof document !== 'undefined' && document.visibilityState === 'visible',
  )
  #scrolledTarget: string | undefined
  #followGeneration = 0

  constructor(deps: WorkspaceScrollDeps) {
    this.#deps = deps
    this.followingLatest = deps.targetMessageId() === undefined

    useMount(() => {
      const update = () => {
        this.documentVisible = document.visibilityState === 'visible'
      }
      const stop = on(document, 'visibilitychange', update)
      return stop
    })

    watch(
      () => this.#deps.targetMessageId(),
      (target) => {
        this.followingLatest = target === undefined
      },
    )

    watch(
      () =>
        this.#deps.targetMessageId() === undefined
          ? undefined
          : {
              target: this.#deps.targetMessageId(),
              ready:
                this.#deps.room().loaded &&
                this.#deps.room().workspace?.workspaceId === this.#deps.workspaceId(),
              found: this.highlightedMessageId !== undefined,
              loading: this.#deps.room().loadingOlder,
              failed: this.#deps.room().olderLoadFailed,
              hasOlder: this.#deps.room().hasOlder,
            },
      (link) => {
        if (!link || !link.ready || link.target === undefined) {
          this.#followGeneration += 1
          this.#scrolledTarget = undefined
          return
        }
        if (link.target === this.#scrolledTarget) return
        this.#scrolledTarget = undefined
        if (link.loading) return
        if (link.found) void this.#centerMessage(link.target, ++this.#followGeneration)
        else if (!link.hasOlder) this.#scrolledTarget = link.target
        else if (!link.failed) void this.#deps.room().loadOlder()
      },
    )

    watch(
      () =>
        `${this.#deps.room().loaded}:${this.#deps.workspace()?.lastMessageSeq ?? 0}:${this.#deps.room().readPosition}:${this.followingLatest}:${this.pageVisible}`,
      () => {
        const room = this.#deps.room()
        const workspace = this.#deps.workspace()
        if (!room.loaded || workspace === undefined || !this.followingLatest || !this.pageVisible)
          return
        if (workspace.lastMessageSeq > room.readPosition)
          void room.markRead(workspace.lastMessageSeq)
      },
    )

    watch(
      () => this.pageVisible,
      (visible) => {
        const room = this.#deps.room()
        const workspace = this.#deps.workspace()
        if (!visible || !room.loaded || workspace === undefined) return
        room.retryBlockedRead()
        if (!this.followingLatest) return
        if (workspace.lastMessageSeq > room.readPosition)
          void room.markRead(workspace.lastMessageSeq)
      },
    )
  }

  get pageVisible(): boolean {
    return this.documentVisible && !this.#deps.fileOnly()
  }

  get highlightedMessageId(): string | undefined {
    const target = this.#deps.targetMessageId()
    return target !== undefined &&
      this.#deps.room().messages.some((message) => message.messageId === target)
      ? target
      : undefined
  }

  #pendingDeepLink(): boolean {
    return (
      this.#deps.targetMessageId() !== undefined &&
      this.#scrolledTarget !== this.#deps.targetMessageId()
    )
  }

  async #centerMessage(target: string, generation: number): Promise<void> {
    await tick()
    if (
      generation !== this.#followGeneration ||
      this.#deps.targetMessageId() !== target ||
      this.#deps.isDisposed()
    )
      return
    const viewport = this.scroller
    if (!viewport) return
    const element = viewport.querySelector(`[data-message-id="${CSS.escape(target)}"]`)
    if (!element) return
    this.#scrolledTarget = target
    const message = element.getBoundingClientRect()
    const top = viewport.getBoundingClientRect().top + viewport.clientTop
    const inset = Math.max(0, (viewport.clientHeight - message.height) / 2)
    viewport.scrollTop += message.top - top - inset
    this.followingLatest = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
  }

  readonly followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    this.scroller = viewport
    let followedTop = 0
    const updatePosition = () => {
      if (this.#deps.fileOnly() || !this.followingLatest || this.#pendingDeepLink()) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    const onscroll = () => {
      if (this.#deps.fileOnly() || this.#pendingDeepLink()) return
      if (this.followingLatest && viewport.scrollTop === followedTop) return
      this.followingLatest = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const stopScroll = on(viewport, 'scroll', onscroll)
    updatePosition()
    return () => {
      if (this.scroller === viewport) this.scroller = undefined
      stopScroll()
      observer.disconnect()
    }
  }

  async loadEarlierMessages(): Promise<void> {
    const viewport = this.scroller
    const anchor = viewport?.querySelector('[data-message-id]')
    if (!viewport || !anchor) return
    const generation = this.#followGeneration
    const scrollTop = viewport.scrollTop
    const anchorOffset = () =>
      anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    const offset = anchorOffset()
    await this.#deps.room().loadOlder()
    await tick()
    if (
      generation !== this.#followGeneration ||
      viewport !== this.scroller ||
      this.#deps.fileOnly() ||
      this.followingLatest ||
      !anchor.isConnected ||
      viewport.scrollTop !== scrollTop
    )
      return
    viewport.scrollTop += anchorOffset() - offset
  }

  jumpToLatest(): void {
    this.#followGeneration += 1
    const target = this.#deps.targetMessageId()
    if (target !== undefined) this.#scrolledTarget = target
    const viewport = this.scroller
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    this.followingLatest = true
  }
}
