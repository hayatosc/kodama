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

  constructor(deps: WorkspaceTurnActionsDeps) {
    this.#deps = deps
  }

  async stopTurn(turnId: string): Promise<void> {
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
    try {
      const stopped = await stopWorkspace({ workspaceId: id, turnId })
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

  async stopAll(): Promise<void> {
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
    try {
      const stopped = await stopWorkspace({ workspaceId: id })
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

  async retry(turnId: string): Promise<void> {
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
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
    }
  }
}
