import { SvelteSet } from 'svelte/reactivity'
import { formatFailureReason } from '#shared/api/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import { retryWorkspaceTurn, stopWorkspace } from '#widgets/app-shell/index.js'
import type { createWorkspaceRoomState } from '#entities/workspace/index.js'

type WorkspaceRoom = ReturnType<typeof createWorkspaceRoomState>

interface WorkspaceTurnActionsDeps {
  workspaceId: () => string
  room: () => WorkspaceRoom
}

export class WorkspaceTurnActions {
  readonly #deps: WorkspaceTurnActionsDeps
  readonly retrying = new SvelteSet<string>()
  readonly stopping = new SvelteSet<string>()
  stoppingAll = $state(false)

  constructor(deps: WorkspaceTurnActionsDeps) {
    this.#deps = deps
  }

  async stopTurn(turnId: string): Promise<void> {
    if (this.stoppingAll || this.stopping.has(turnId)) return
    this.stopping.add(turnId)
    try {
      await this.#stop(turnId)
    } finally {
      this.stopping.delete(turnId)
    }
  }

  get stopAllDisabled(): boolean {
    return this.stoppingAll || this.stopping.size > 0 || this.retrying.size > 0
  }

  async stopAll(): Promise<void> {
    if (this.stopAllDisabled) return
    this.stoppingAll = true
    try {
      await this.#stop()
    } finally {
      this.stoppingAll = false
    }
  }

  async #stop(turnId?: string): Promise<void> {
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
    try {
      const stopped = await stopWorkspace({
        workspaceId: id,
        ...(turnId === undefined ? {} : { turnId }),
      })
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
        room.applyEvent({ type: 'route', workspaceId: id, messageId, active: false })
      }
    } catch (error) {
      toast('返信を停止できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  retryDisabled(turnId: string): boolean {
    return this.stoppingAll || this.retrying.has(turnId)
  }

  async retry(turnId: string): Promise<void> {
    if (this.retryDisabled(turnId)) return
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
    this.retrying.add(turnId)
    try {
      const result = await retryWorkspaceTurn({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        turnId,
      })
      room.applyEvent({ type: 'turn', workspaceId: id, turn: result.turn })
    } catch (error) {
      toast('返信を再試行できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      this.retrying.delete(turnId)
    }
  }
}
