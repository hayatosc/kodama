import { isHttpError } from '@sveltejs/kit'
import { tick } from 'svelte'
import {
  recipientProblem,
  repeatsPendingSend,
  type PendingSend,
} from '#entities/workspace/index.js'
import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import { sendWorkspaceMessage } from '#widgets/app-shell/index.js'
import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
import type {
  AgentSummary,
  WorkspaceMemberView,
  WorkspaceMessageView,
} from '@kodama/agents/protocol'

type WorkspaceRoom = ReturnType<typeof createWorkspaceRoomState>

interface WorkspaceComposerDeps {
  workspaceId: () => string
  room: () => WorkspaceRoom
  agents: () => readonly AgentSummary[]
  refreshAgents: () => (() => Promise<AgentSummary[]>) | undefined
  activeMembers: () => readonly WorkspaceMemberView[]
  archived: () => boolean
  isDisposed: () => boolean
  focusComposer: () => void
}

export class WorkspaceComposerState {
  readonly #deps: WorkspaceComposerDeps
  sending = $state(false)
  picker = $state<'select' | 'send'>()
  everyoneEpoch = $state<number | null>(null)

  constructor(deps: WorkspaceComposerDeps) {
    this.#deps = deps
  }

  get draft(): string {
    return this.#deps.room().draft(this.#deps.workspaceId())
  }

  get everyone(): boolean {
    return (
      this.everyoneEpoch === this.#deps.room().membershipEpoch &&
      this.#deps.activeMembers().length > 1
    )
  }

  resetRecipients(): void {
    this.everyoneEpoch = null
  }

  setDraft(value: string): void {
    this.#deps.room().setDraft(this.#deps.workspaceId(), value)
  }

  async send(forcedMention?: string): Promise<void> {
    const id = this.#deps.workspaceId()
    if (this.sending || this.#deps.archived() || this.#deps.room().workspaceId !== id) return
    const content = this.draft.trim()
    if (content.length === 0) return
    const draftBefore = this.#deps.room().draft(id)
    const everyoneBefore = this.everyoneEpoch
    const replyBefore = this.#deps.room().replyTarget(id)
    const sendEveryone = this.everyone && replyBefore === undefined
    const picked = sendEveryone ? undefined : forcedMention
    const mentionsBefore = this.#deps.room().mentions(id)
    const lostRecipients = sendEveryone ? [] : this.#deps.room().lostRecipients(id)
    const selection = sendEveryone ? [] : [...this.#deps.room().chosenRecipients(id)]
    const mentions = sendEveryone ? [] : picked === undefined ? [...mentionsBefore] : [picked]
    const replyToMessageId = replyBefore?.messageId
    const replyAgentId = replyBefore?.actor.kind === 'agent' ? replyBefore.actor.agentId : undefined
    const choiceRequired = lostRecipients.length > 0
    const composer = { draftBefore, mentionsBefore, everyoneBefore }
    const pending = this.#deps.room().pendingSend(id)
    const membershipBefore = this.#deps.room().membershipEpoch
    const pendingQueues = this.#deps.room().participationSaves(id)
    const needsRegistry =
      sendEveryone || mentions.length > 0 || replyAgentId !== undefined || choiceRequired
    this.sending = true
    try {
      if (
        pending !== undefined &&
        repeatsPendingSend(pending, {
          content,
          everyone: sendEveryone,
          selection,
          picked,
          replyToMessageId,
        })
      ) {
        await this.#deliver(id, pending, composer)
        return
      }
      if (!needsRegistry) {
        await Promise.allSettled(pendingQueues)
      } else {
        let latestAgents: readonly AgentSummary[]
        try {
          const refresh = this.#deps.refreshAgents()
          latestAgents = refresh === undefined ? this.#deps.agents() : await refresh()
        } catch {
          toast('メッセージを送信できません', {
            description:
              'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
            variant: 'destructive',
          })
          return
        }
        if (
          this.#deps.isDisposed() ||
          this.#deps.room().workspaceId !== id ||
          this.#deps.archived()
        )
          return
        if (sendEveryone && this.#deps.room().membershipEpoch !== membershipBefore) {
          this.everyoneEpoch = null
          toast('メッセージを送信できません', {
            description:
              '確認中にメンバーが変更されました。宛先を確認してからもう一度送信してください。',
            variant: 'destructive',
          })
          return
        }
        const problem = recipientProblem(
          mentions,
          replyAgentId,
          latestAgents,
          this.#deps.room().workspace?.members ?? [],
          choiceRequired,
        )
        if (problem === 'picker') {
          this.picker = 'send'
          return
        }
        if (problem !== undefined) {
          toast('メッセージを送信できません', {
            description:
              problem === 'mention'
                ? '宛先のメンバーは現在利用できないため送信できません。宛先を確認してから送信してください。'
                : problem === 'reply'
                  ? '返信先のメンバーは現在利用できないため送信できません。返信先を解除するか、別の宛先を選んでください。'
                  : '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
            variant: 'destructive',
          })
          return
        }
      }
      if (this.#deps.isDisposed() || this.#deps.room().workspaceId !== id || this.#deps.archived())
        return
      if (this.#deps.room().pendingSend(id)?.requestId !== pending?.requestId) return
      const request: PendingSend = {
        requestId: crypto.randomUUID(),
        content,
        mentions,
        everyone: sendEveryone,
        selection,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      }
      this.#deps.room().setPendingSend(id, request)
      await this.#deliver(id, request, composer)
    } finally {
      this.sending = false
    }
  }

  async #deliver(
    id: string,
    request: PendingSend,
    composer: {
      draftBefore: string
      mentionsBefore: readonly string[]
      everyoneBefore: number | null
    },
  ): Promise<void> {
    const { requestId, content, mentions, everyone: sendEveryone, replyToMessageId } = request
    const { draftBefore, mentionsBefore, everyoneBefore } = composer
    const routeEpoch = this.#deps.room().snapshotEpoch
    this.picker = undefined
    try {
      const result = await sendWorkspaceMessage({
        workspaceId: id,
        requestId,
        content,
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(sendEveryone ? { everyone: true } : {}),
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      })
      const ownsRequest = this.#deps.room().pendingSend(id)?.requestId === requestId
      this.#deps.room().clearPendingSend(id, requestId)
      this.#deps.room().applyEvent({ type: 'message', workspaceId: id, message: result.message })
      for (const turn of result.turns)
        this.#deps.room().applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const turn of result.cancelledTurns ?? []) {
        this.#deps.room().applyEvent({ type: 'turn', workspaceId: id, turn })
      }
      if (this.#deps.room().snapshotEpoch === routeEpoch) {
        this.#deps.room().applyEvent({
          type: 'route',
          workspaceId: id,
          messageId: result.message.messageId,
          active: result.routing === true,
        })
      }
      if (result.needsMemberSelection) {
        if (ownsRequest && this.#deps.room().draft(id) === draftBefore)
          this.#deps.room().setDraft(id, '')
        toast('メッセージの宛先を確定できませんでした', {
          description: '送信済みのメッセージに返信して宛先を選んでください。',
          variant: 'destructive',
        })
        return
      }
      if (!ownsRequest) return
      if (this.#deps.room().draft(id) === draftBefore) this.#deps.room().setDraft(id, '')
      if (this.everyoneEpoch === everyoneBefore) this.everyoneEpoch = null
      const currentMentions = this.#deps.room().mentions(id)
      if (
        currentMentions.length === mentionsBefore.length &&
        currentMentions.every((item, index) => item === mentionsBefore[index])
      ) {
        this.#deps.room().setMentions(id, [])
      }
      if (this.#deps.room().replyTarget(id)?.messageId === replyToMessageId) {
        this.#deps.room().setReplyTarget(id, undefined)
      }
    } catch (error) {
      // The service looks up the request before it checks anything else, so a refusal means the
      // message was never saved and the next attempt may choose recipients again.
      if (isHttpError(error, 400)) this.#deps.room().clearPendingSend(id, requestId)
      if (reasonOf(error).includes('workspace_member_selection_required')) {
        this.picker = 'send'
        return
      }
      toast('メッセージを送信できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  chooseRecipient(agentId: string): void {
    if (this.picker === 'send') {
      void this.send(agentId)
      return
    }
    this.everyoneEpoch = null
    this.#deps.room().toggleMention(this.#deps.workspaceId(), agentId)
  }

  toggleEveryone(): void {
    this.everyoneEpoch = this.everyone ? null : this.#deps.room().membershipEpoch
    this.#deps.room().setMentions(this.#deps.workspaceId(), [])
    this.#deps.room().setReplyTarget(this.#deps.workspaceId(), undefined)
  }

  async finishPicking(): Promise<void> {
    this.picker = undefined
    await tick()
    this.#deps.focusComposer()
  }

  replyTo(message: WorkspaceMessageView): void {
    const room = this.#deps.room()
    const workspaceId = this.#deps.workspaceId()
    const current = room.replyTarget(workspaceId)
    if (current?.messageId === message.messageId) {
      room.setReplyTarget(workspaceId, undefined)
    } else {
      this.everyoneEpoch = null
      room.setReplyTarget(workspaceId, message)
    }
    void tick().then(() => this.#deps.focusComposer())
  }
}
