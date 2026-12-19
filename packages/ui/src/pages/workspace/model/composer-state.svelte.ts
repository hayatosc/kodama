import { untrack } from 'svelte'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { formatFailureReason } from '#shared/api/failure.js'
import { announce } from '#shared/lib/announce.js'
import { useMount, watch } from '#shared/lib/effects/index.js'
import { toast } from '#shared/ui/toast/index.js'
import { cancelRun, sendInput } from '../api/workspace.remote.js'
import { createOutbox, type Outgoing } from './outbox.js'
import { createOutgoing, shownQueue } from './outgoing.svelte.js'
import {
  landedRequestIds,
  pendingEchoes,
  pendingFollowUps,
  userItemKeys,
  type OptimisticSend,
} from './transcript.js'
import type { createLiveWorkspace } from './live.svelte.js'

export interface WorkspaceComposerDeps {
  getCurrentAgentId: () => string | undefined
  live: ReturnType<typeof createLiveWorkspace>
  beforeSend: (agentId: string) => Promise<number | 'stale' | 'unapplied' | 'unsaved'>
  onStale: (agentId: string) => void
}

export function createWorkspaceComposer(deps: WorkspaceComposerDeps) {
  let drafts: Record<string, string> = $state({})
  const draft = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? (drafts[agentId] ?? '') : ''
  })

  function setDraft(text: string): void {
    const agentId = deps.getCurrentAgentId()
    if (agentId) drafts[agentId] = text
  }

  const unknownLabels = new SvelteMap<string, (submissionId: number) => void>()
  const outgoing = createOutgoing()
  const userItems = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? deps.live.live(agentId).items : []
  })
  const serverQueue = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return agentId ? deps.live.queue(agentId) : []
  })
  const echoed = $derived(
    `${deps.getCurrentAgentId() ?? ''}\n${userItemKeys(userItems).join('\n')}`,
  )
  const queueSig = $derived(
    `${deps.getCurrentAgentId() ?? ''}\n${serverQueue.map((item) => `${item.submissionId}:${item.text}`).join('\n')}`,
  )

  const optimistic = $derived.by(() => {
    const keys = echoed
    const stored = outgoing.all
    const agentId = deps.getCurrentAgentId()
    return pendingEchoes(
      untrack(() => {
        void keys
        return userItems
      }),
      stored.filter((send) => send.agentId === agentId),
    )
  })

  const extraQueue = $derived.by(() => {
    const signature = queueSig
    const keys = echoed
    const stored = outgoing.all
    const agentId = deps.getCurrentAgentId()
    return pendingFollowUps(
      untrack(() => {
        void signature
        return serverQueue
      }),
      stored.filter((send) => send.agentId === agentId),
      untrack(() => {
        void keys
        return userItems
      }),
    )
  })

  const composerQueue = $derived.by(() => {
    const signature = queueSig
    const extras = extraQueue
    return shownQueue(
      untrack(() => {
        void signature
        return serverQueue
      }),
      extras,
    )
  })

  const outbox = createOutbox(deps.beforeSend, async (message) => {
    const label =
      unknownLabels.get(message.requestId) ?? deps.live.labelOnAck(message.agentId, message.content)
    try {
      const ack = await sendInput(message)
      if (ack !== 'stale') {
        label(ack.submissionId)
        unknownLabels.delete(message.requestId)
      }
      return ack
    } catch (error) {
      unknownLabels.set(message.requestId, label)
      throw error
    }
  })

  let retrying: string[] = $state.raw<string[]>([])
  let storageReady = $state(false)
  const reconciled = new SvelteSet<string>()

  useMount(() => {
    outgoing.load()
    storageReady = true
  })

  watch(
    () => {
      const agentId = deps.getCurrentAgentId()
      return storageReady && agentId && deps.live.live(agentId).loaded ? agentId : undefined
    },
    (id) => {
      if (!id || reconciled.has(id)) return
      reconciled.add(id)
      outgoing.reconcile(id, deps.live.live(id).items, deps.live.queue(id))
    },
  )

  watch(
    () => `${echoed}\0${queueSig}`,
    () => {
      const agentId = deps.getCurrentAgentId()
      if (!agentId) return
      outgoing.settle(agentId, userItems, serverQueue)
    },
  )

  function caughtUp(): void {
    outgoing.settle(deps.getCurrentAgentId(), userItems, serverQueue)
  }

  const failedNow = $derived.by(() => {
    const keys = echoed
    const agentId = deps.getCurrentAgentId()
    const mine = outgoing.all.filter((send) => send.agentId === agentId)
    const landed = untrack(() => {
      void keys
      return landedRequestIds(userItems, mine)
    })
    return mine
      .filter((send) => send.phase === 'failed' && !landed.has(send.requestId))
      .map((send) => ({
        requestId: send.requestId,
        text: send.text,
        sending: retrying.includes(send.requestId),
      }))
  })

  let unsent: { id: string; agentId: string; text: string; whenBusy: Outgoing['whenBusy'] }[] =
    $state([])
  const unsentNow = $derived.by(() => {
    const agentId = deps.getCurrentAgentId()
    return unsent
      .filter((message) => message.agentId === agentId)
      .map((message) => ({ id: message.id, text: message.text }))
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

  async function send(text: string, whenBusy: 'steer' | 'followUp'): Promise<void> {
    const agentId = deps.getCurrentAgentId()
    if (!agentId) return
    const requestId = crypto.randomUUID()
    const echo: OptimisticSend = {
      requestId,
      agentId,
      text,
      whenBusy,
      phase: 'sending',
      seenKeys: userItemKeys(deps.live.live(agentId).items),
    }
    outgoing.add(echo)
    caughtUp()
    const outcome = await outbox.send(agentId, text, whenBusy, requestId)
    if (outcome.status === 'accepted') {
      if (whenBusy === 'followUp') {
        outgoing.patch(requestId, { submissionId: outcome.submissionId })
        caughtUp()
        announce('メッセージが受け付けられました')
      }
      return
    }
    if (outcome.status === 'failed') {
      outgoing.patch(requestId, { phase: 'failed' })
      caughtUp()
      toast('送信に失敗しました', {
        description: formatFailureReason(outcome.error),
        variant: 'destructive',
      })
      return
    }
    if (outcome.status === 'sending') return
    outgoing.remove(requestId)
    caughtUp()
    if (!(drafts[agentId] ?? '').trim()) drafts[agentId] = text
    else unsent = [...unsent, { id: crypto.randomUUID(), agentId, text, whenBusy }]
    if (outcome.status !== 'stopped') stopped(agentId, outcome.status)
  }

  function sendUnsent(id: string): void {
    const agentId = deps.getCurrentAgentId()
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== agentId) return
    unsent = unsent.filter((each) => each.id !== id)
    void send(message.text, message.whenBusy)
  }

  function restoreUnsent(id: string): void {
    const agentId = deps.getCurrentAgentId()
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== agentId || draft.trim() !== '') return
    unsent = unsent.filter((each) => each.id !== id)
    setDraft(message.text)
  }

  function dropUnsent(id: string): void {
    unsent = unsent.filter((each) => each.id !== id)
  }

  async function retry(requestId: string): Promise<void> {
    const message = outgoing.all.find((send) => send.requestId === requestId)
    if (!message || message.phase !== 'failed') return
    retrying = [...retrying, requestId]
    const outcome = await outbox.retry({
      agentId: message.agentId,
      content: message.text,
      whenBusy: message.whenBusy,
      requestId: message.requestId,
    })
    retrying = retrying.filter((each) => each !== requestId)
    if (outcome.status === 'accepted') {
      outgoing.patch(requestId, { phase: 'sending', submissionId: outcome.submissionId })
      caughtUp()
      if (message.whenBusy === 'followUp') announce('メッセージが受け付けられました')
    } else if (outcome.status === 'failed') {
      toast('再送に失敗しました', {
        description: formatFailureReason(outcome.error),
        variant: 'destructive',
      })
    } else if (outcome.status !== 'sending' && outcome.status !== 'stopped')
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
      await outbox.stop(agentId, cancelRun)
    } catch (error) {
      toast('停止できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  const transcriptOptimistic = $derived(
    optimistic.map((echo) => ({
      requestId: echo.requestId,
      text: echo.text,
      phase: retrying.includes(echo.requestId) ? ('sending' as const) : echo.phase,
    })),
  )

  return {
    get draft() {
      return draft
    },
    setDraft,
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
    send,
    sendUnsent,
    restoreUnsent,
    dropUnsent,
    retry,
    discard,
    cancel,
  }
}
