import { untrack } from 'svelte'
import { on } from 'svelte/events'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import {
  attachmentError,
  fitPhoto,
  messageLabel,
  type DraftFile,
} from '#features/compose-message/index.js'
import { answerWithin } from '#shared/api/answer-within.js'
import { formatFailureReason } from '#shared/api/failure.js'
import { announce } from '#shared/lib/announce.js'
import { useMount, watch } from '#shared/lib/effects/index.js'
import { toastFailure } from '#shared/lib/toast-failure.js'
import { toast } from '#shared/ui/toast/index.js'
import { uploadAttachment } from '../api/upload.js'
import { cancelRun, sendInput, wasWithdrawn } from '../api/workspace.remote.js'
import { draftWithRequest } from './direct-request.js'
import { createDrafts } from './drafts.svelte.js'
import { createOutbox, type Outgoing } from './outbox.js'
import { createOutgoing, shownQueue } from './outgoing.svelte.js'
import {
  landedRequestIds,
  pendingEchoes,
  pendingFollowUps,
  userItemKeys,
  type OptimisticSend,
  unplacedSends,
} from './transcript.js'
import type { createLiveWorkspace } from './live.svelte.js'
import type { AttachmentRef } from '@kodama/agents/events'

export interface WorkspaceComposerDeps {
  getCurrentAgentId: () => string | undefined
  nameOf: (agentId: string) => string | undefined
  live: ReturnType<typeof createLiveWorkspace>
  beforeSend: (agentId: string) => Promise<number | 'stale' | 'unapplied' | 'unsaved'>
  onStale: (agentId: string) => void
  onFailed: () => void
}

export function createWorkspaceComposer(deps: WorkspaceComposerDeps) {
  const drafts = createDrafts()
  const draft = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? drafts.of(agentId) : ''
  })

  const rewrites = new SvelteMap<string, NonNullable<Outgoing['handoffRewrite']>>()
  function setDraft(text: string, rewrite?: Outgoing['handoffRewrite']): void {
    const agentId = deps.getCurrentAgentId()
    if (!agentId) return
    if (rewrite) rewrites.set(agentId, rewrite)
    else if (!text.trim()) rewrites.delete(agentId)
    drafts.set(agentId, text)
  }

  const files = new SvelteMap<string, DraftFile[]>()
  function addToDraft(agentId: string, request: string, added: readonly DraftFile[]): void {
    drafts.set(agentId, draftWithRequest(drafts.of(agentId), request))
    if (added.length === 0) return
    const kept = (files.get(agentId) ?? []).filter(
      (file) =>
        !added.some(({ filename, size }) => file.filename === filename && file.size === size),
    )
    const next = [...kept, ...added]
    const problem = attachmentError(next)
    if (problem === undefined) files.set(agentId, next)
    else toast('ファイルを添付できませんでした', { description: problem, variant: 'destructive' })
  }

  const attachments = $derived(files.get(deps.getCurrentAgentId() ?? '') ?? [])

  function setAttachments(next: DraftFile[]): void {
    const agentId = deps.getCurrentAgentId()
    if (!agentId) return
    if (next.length) files.set(agentId, next)
    else files.delete(agentId)
  }

  const unknownLabels = new SvelteMap<string, (submissionId: number) => void>()
  const uploads = new SvelteMap<string, { agentId: string; sent: number }>()
  const uploading = $derived(
    [...uploads.values()].some(({ agentId }) => agentId === deps.getCurrentAgentId()),
  )
  const outgoing = createOutgoing()
  const userItems = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? deps.live.live(agentId).items : []
  })
  const serverQueue = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? deps.live.queue(agentId) : []
  })
  const loaded = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId !== undefined && deps.live.live(agentId).loaded
  })
  const echoed = $derived(
    `${deps.getCurrentAgentId() ?? ''}\n${userItemKeys(userItems).join('\n')}`,
  )
  const queueSig = $derived(
    `${deps.getCurrentAgentId() ?? ''}\n${serverQueue.map((item) => `${item.submissionId}:${item.text}`).join('\n')}`,
  )

  const optimistic = $derived.by(() => {
    const _keys = echoed
    const stored = outgoing.all
    const agentId = deps.getCurrentAgentId()
    return pendingEchoes(
      untrack(() => {
        return userItems
      }),
      stored.filter((send) => send.agentId === agentId),
    )
  })

  const extraQueue = $derived.by(() => {
    const _signature = queueSig
    const _keys = echoed
    const stored = outgoing.all
    const agentId = deps.getCurrentAgentId()
    return pendingFollowUps(
      untrack(() => {
        return serverQueue
      }),
      stored.filter((send) => send.agentId === agentId),
      untrack(() => {
        return userItems
      }),
    )
  })

  const composerQueue = $derived.by(() => {
    const _signature = queueSig
    const extras = extraQueue
    return shownQueue(
      untrack(() => {
        return serverQueue
      }),
      extras,
    )
  })

  async function prepareAttachments(message: Outgoing, signal: AbortSignal) {
    const pending = [...(message.attachments ?? [])]
    const ready: AttachmentRef[] = []
    for (const [index, item] of pending.entries()) {
      if ('missing' in item) throw new Error('Missing attachment')
      const progress = (sent: number) => {
        if (!signal.aborted)
          uploads.set(message.requestId, {
            agentId: message.agentId,
            sent: (index + sent) / pending.length,
          })
      }
      progress(0)
      if ('artifactId' in item) {
        ready.push(item)
        continue
      }
      const uploaded = await uploadAttachment(message.agentId, await fitPhoto(item.file), {
        signal,
        onprogress: progress,
      })
      signal.throwIfAborted()
      pending[index] = uploaded
      outgoing.patch(message.requestId, { attachments: [...pending] })
      ready.push(uploaded)
    }
    return ready
  }

  const outbox = createOutbox(
    deps.beforeSend,
    async ({ attachments = [], ...message }) => {
      // The agent answers a known request ID with its first submission, even one that was withdrawn.
      if (
        retrying.includes(message.requestId) &&
        (await answerWithin(
          wasWithdrawn({ agentId: message.agentId, requestId: message.requestId }),
        ))
      )
        message.requestId = renew(message.requestId)
      const attachmentIds = attachments.map((item) => item.artifactId)
      const label =
        unknownLabels.get(message.requestId) ??
        deps.live.labelOnAck(message.agentId, messageLabel(message.content, attachments))
      try {
        const ack = await answerWithin(
          sendInput({
            ...message,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(attachmentIds.length && { attachmentIds }),
          }),
        )
        if (ack !== 'stale' && 'unavailable' in ack) {
          outgoing.patch(message.requestId, {
            attachments: attachments.map(({ artifactId, filename, size }) =>
              ack.unavailable.includes(artifactId)
                ? { missing: true, filename, size }
                : { artifactId, filename, size },
            ),
          })
          throw new Error('attachment_unavailable')
        }
        if (ack !== 'stale') {
          label(ack.submissionId)
          unknownLabels.delete(message.requestId)
        }
        return ack
      } catch (error) {
        unknownLabels.set(message.requestId, label)
        throw error
      }
    },
    undefined,
    async (message, signal) => {
      const finish = () => uploads.delete(message.requestId)
      uploads.set(message.requestId, { agentId: message.agentId, sent: 0 })
      on(signal, 'abort', finish, { once: true })
      try {
        return await prepareAttachments(message, signal)
      } finally {
        finish()
      }
    },
  )

  let retrying: string[] = $state.raw<string[]>([])
  const renewals = new Map<string, string>()
  const reconciled = new SvelteSet<string>()

  useMount(() => {
    outgoing.load()
    drafts.load()
  })

  watch(
    () => {
      const agentId = deps.getCurrentAgentId()
      return agentId && deps.live.live(agentId).loaded ? agentId : undefined
    },
    (id) => {
      if (!id || reconciled.has(id)) return
      reconciled.add(id)
      outgoing.reconcile(id, deps.live.live(id).items, deps.live.queue(id))
    },
  )

  watch(() => `${echoed}\0${queueSig}\0${loaded}`, caughtUp)

  const unplaced = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? unplacedSends(outgoing.all, agentId, deps.live.live(agentId)) : []
  })
  const unplacedSig = $derived(
    `${deps.live.snapshotCount(deps.getCurrentAgentId() ?? '')}\n${unplaced.map((send) => send.requestId).join('\n')}`,
  )

  watch(
    () => unplacedSig,
    () => {
      for (const send of unplaced) void failIfWithdrawn(send.agentId, send.requestId)
    },
  )

  async function failIfWithdrawn(agentId: string, requestId: string): Promise<void> {
    const withdrawn = await answerWithin(wasWithdrawn({ agentId, requestId })).catch(
      () => undefined,
    )
    if (withdrawn === false) return
    outgoing.patch(requestId, {
      phase: 'failed',
      failure: withdrawn ? '応答を停止したため、読まれる前に取り消されました。' : undefined,
    })
  }

  function caughtUp(): void {
    if (loaded) outgoing.settle(deps.getCurrentAgentId(), userItems, serverQueue)
  }

  const failedNow = $derived.by(() => {
    const _keys = echoed
    const agentId = deps.getCurrentAgentId()
    const mine = outgoing.all.filter((send) => send.agentId === agentId)
    const landed = untrack(() => {
      return landedRequestIds(userItems, mine)
    })
    return mine
      .filter((send) => send.phase === 'failed' && !landed.has(send.requestId))
      .map((send) => ({
        id: send.requestId,
        text: messageLabel(send.text, send.attachments),
        sending: retrying.includes(send.requestId),
        failure: send.failure,
        missing: send.attachments?.find((file) => 'missing' in file)?.filename,
      }))
  })

  let unsent: {
    id: string
    agentId: string
    text: string
    whenBusy: Outgoing['whenBusy']
    handoffRewrite?: Outgoing['handoffRewrite']
    attachments: DraftFile[]
  }[] = $state.raw([])
  const unsentNow = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return unsent
      .filter((message) => message.agentId === agentId)
      .map((message) => ({ id: message.id, text: messageLabel(message.text, message.attachments) }))
  })

  function stopped(agentId: string, status: 'unsaved' | 'unapplied' | 'stale'): void {
    if (status === 'stale') deps.onStale(agentId)
    toast('送信を中止しました', {
      description:
        status === 'unsaved'
          ? '設定を保存できませんでした'
          : status === 'stale'
            ? '設定が更新されました。最新の設定を確認してから再送してください'
            : '設定がまだエージェントに反映されていません',
      variant: 'destructive',
    })
  }

  /** Shown beside the message; a notice is only for someone who has moved to another chat. */
  function failed(agentId: string, requestId: string, error: unknown): void {
    const failure = formatFailureReason(error)
    outgoing.patch(requestId, { phase: 'failed', failure })
    caughtUp()
    deps.onFailed()
    if (agentId === deps.getCurrentAgentId()) return
    const name = deps.nameOf(agentId)
    toast(name ? `${name}への送信に失敗しました` : '送信に失敗しました', {
      description: failure,
      variant: 'destructive',
    })
  }

  async function send(
    text: string,
    whenBusy: 'steer' | 'followUp',
    attachments: DraftFile[] = [],
    handoffRewrite?: Outgoing['handoffRewrite'],
  ): Promise<void> {
    const agentId = deps.getCurrentAgentId()
    if (!agentId) return
    const requestId = crypto.randomUUID()
    const echo: OptimisticSend = {
      requestId,
      agentId,
      text,
      attachments,
      whenBusy,
      ...(handoffRewrite && { handoffRewrite }),
      phase: 'sending',
      seenKeys: userItemKeys(deps.live.live(agentId).items),
    }
    outgoing.add(echo)
    caughtUp()
    const outcome = await outbox.send(
      agentId,
      text,
      whenBusy,
      requestId,
      attachments,
      handoffRewrite,
    )
    if (outcome.status === 'accepted') {
      outgoing.patch(requestId, { submissionId: outcome.submissionId })
      caughtUp()
      if (whenBusy === 'followUp') announce('メッセージが受け付けられました')
      return
    }
    if (outcome.status === 'failed') {
      failed(agentId, requestId, outcome.error)
      return
    }
    if (outcome.status === 'sending') return
    const saved =
      outgoing.all.find((item) => item.requestId === requestId)?.attachments ?? attachments
    outgoing.remove(requestId)
    caughtUp()
    if (!drafts.of(agentId).trim() && !files.get(agentId)?.length) {
      drafts.set(agentId, text)
      if (handoffRewrite) rewrites.set(agentId, handoffRewrite)
      if (saved.length) files.set(agentId, saved)
    } else
      unsent = [
        ...unsent,
        { id: crypto.randomUUID(), agentId, text, whenBusy, attachments: saved, handoffRewrite },
      ]
    if (outcome.status !== 'stopped') stopped(agentId, outcome.status)
  }

  function sendUnsent(id: string): void {
    const agentId = deps.getCurrentAgentId()
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== agentId) return
    unsent = unsent.filter((each) => each.id !== id)
    void send(message.text, message.whenBusy, message.attachments, message.handoffRewrite)
  }

  function restoreUnsent(id: string): void {
    const agentId = deps.getCurrentAgentId()
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== agentId || draft.trim() !== '' || attachments.length) return
    unsent = unsent.filter((each) => each.id !== id)
    setDraft(message.text, message.handoffRewrite)
    setAttachments(message.attachments)
  }

  function dropUnsent(id: string): void {
    unsent = unsent.filter((each) => each.id !== id)
  }

  function reselect(requestId: string, file: File): void {
    const message = outgoing.all.find((send) => send.requestId === requestId)
    if (!message || message.phase !== 'failed' || message.agentId !== deps.getCurrentAgentId())
      return
    const attachments = [...(message.attachments ?? [])]
    const index = attachments.findIndex((item) => 'missing' in item)
    const original = attachments[index]
    if (!original) return
    if (original.filename !== file.name || original.size !== file.size) {
      toast(`元のファイル「${original.filename}」を選択してください`, { variant: 'destructive' })
      return
    }
    attachments[index] = { file, filename: file.name, size: file.size }
    outgoing.patch(requestId, { attachments })
  }

  function renew(requestId: string): string {
    const next = crypto.randomUUID()
    unknownLabels.delete(requestId)
    outgoing.patch(requestId, { requestId: next })
    renewals.set(requestId, next)
    retrying = retrying.map((each) => (each === requestId ? next : each))
    return next
  }

  async function retry(requestId: string): Promise<void> {
    const message = outgoing.all.find((send) => send.requestId === requestId)
    if (
      !message ||
      message.phase !== 'failed' ||
      message.attachments?.some((file) => 'missing' in file)
    )
      return
    retrying = [...retrying, requestId]
    const outcome = await outbox.retry({
      agentId: message.agentId,
      content: message.text,
      ...(message.handoffRewrite && { handoffRewrite: message.handoffRewrite }),
      attachments: message.attachments,
      whenBusy: message.whenBusy,
      requestId,
    })
    const renewed = renewals.get(requestId)
    renewals.delete(requestId)
    requestId = renewed ?? requestId
    retrying = retrying.filter((each) => each !== requestId)
    if (outcome.status === 'accepted') {
      outgoing.patch(requestId, {
        phase: 'sending',
        failure: undefined,
        submissionId: outcome.submissionId,
        seenQueued: false,
      })
      caughtUp()
      if (message.whenBusy === 'followUp') announce('メッセージが受け付けられました')
    } else if (outcome.status === 'failed') failed(message.agentId, requestId, outcome.error)
    else if (outcome.status !== 'sending' && outcome.status !== 'stopped')
      stopped(message.agentId, outcome.status)
  }

  function discard(requestId: string): void {
    unknownLabels.delete(requestId)
    outgoing.remove(requestId)
    caughtUp()
  }

  async function cancel(): Promise<void> {
    const agentId = deps.getCurrentAgentId()
    if (!agentId) return
    try {
      await outbox.stop(agentId, (id) => answerWithin(cancelRun(id)))
    } catch (error) {
      deps.onFailed()
      toastFailure({ refused: '停止できませんでした', unknown: '停止できたか分かりません' }, error)
    }
  }

  const transcriptOptimistic = $derived(
    optimistic.map((echo) => ({
      requestId: echo.requestId,
      text: echo.text,
      attachments: echo.attachments,
      uploaded: uploads.get(echo.requestId)?.sent,
    })),
  )

  const starting = $derived(optimistic.length > 0 || failedNow.some(({ sending }) => sending))

  return {
    get starting() {
      return starting
    },
    get draft() {
      return draft
    },
    setDraft,
    addToDraft,
    get attachments() {
      return attachments
    },
    setAttachments,
    get uploading() {
      return uploading
    },
    get queue() {
      return composerQueue
    },
    get failed() {
      return failedNow
    },
    get unsent() {
      return unsentNow
    },
    get transcriptOptimistic() {
      return transcriptOptimistic
    },
    caughtUp,
    sendDraft(text: string, whenBusy: Outgoing['whenBusy'], attachments: DraftFile[]) {
      return send(text, whenBusy, attachments, rewrites.get(deps.getCurrentAgentId() ?? ''))
    },
    resend(message: Pick<OptimisticSend, 'text' | 'attachments' | 'handoffRewrite'>) {
      return send(message.text, 'steer', message.attachments, message.handoffRewrite)
    },
    sendUnsent,
    restoreUnsent,
    dropUnsent,
    retry,
    reselect,
    discard,
    cancel,
  }
}
