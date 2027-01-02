<script lang="ts">
  import { resolve } from '$app/paths'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { HandoffCardsModel } from '../model/handoff-cards.svelte.js'
  import type {
    AgentSummary,
    HandoffDestination,
    HandoffView,
    WorkspaceSummary,
  } from '@kodama/agents/protocol'

  let {
    agentId,
    requestId,
    items = [],
    workspaces,
    agents,
    onrewrite,
    onchanged,
  }: {
    agentId: string
    requestId: string
    items: readonly HandoffView[]
    workspaces: readonly WorkspaceSummary[]
    agents: readonly AgentSummary[]
    onrewrite?:
      | ((
          item: HandoffView,
          selectedWorkspaceId: string | undefined,
          destination: string | undefined,
        ) => void)
      | undefined
    onchanged?: () => void | Promise<void>
  } = $props()

  const handoffs = new HandoffCardsModel({
    agentId: () => agentId,
    requestId: () => requestId,
    items: () => items,
    workspaces: () => workspaces,
    onchanged: () => onchanged,
  })
  const eligible = $derived(
    agents.filter((agent) => agent.kind === 'working' && agent.status === 'active'),
  )

  function memberNames(ids: readonly string[]): string {
    const names = ids
      .map((id) => agents.find((agent) => agent.agentId === id)?.displayName)
      .filter(Boolean)
    return names.length > 0 ? names.join('、') : 'メンバー未設定'
  }

  function activity(item: HandoffDestination): string {
    const date = new Date(item.updatedAt)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleString('ja-JP', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }
</script>

<div class="flex flex-col gap-2">
  {#each handoffs.displayItems as item (item.handoffKey)}
    <section
      class="max-w-message rounded-2xl border bg-card p-3 text-sm shadow-sm"
      aria-label={
        item.action === 'open' ? 'ワークスペースを開く提案' : 'ワークスペースへの投稿提案'
      }
    >
      {#if item.state === 'proposed'}
        <p class="font-semibold">
          {item.action === 'open'
            ? 'このワークスペースを開きますか？'
            : 'このワークスペースに投稿しますか？'}
        </p>
        {#if item.newWorkspace !== undefined}
          {#if handoffs.editingKey === item.handoffKey}
            <label class="mt-2 flex flex-col gap-1">
              <span class="text-xs text-muted-foreground">新しいワークスペースの名前</span>
              <Input bind:value={handoffs.name} aria-label="ワークスペース名" />
            </label>
            <label class="mt-2 flex flex-col gap-1">
              <span class="text-xs text-muted-foreground">目的</span>
              <Textarea
                bind:value={handoffs.instructions}
                rows={2}
                aria-label="ワークスペースの目的"
              />
            </label>
            <fieldset class="mt-2">
              <legend class="text-xs text-muted-foreground">担当エージェント</legend>
              <div class="mt-1 flex flex-wrap gap-2">
                {#each eligible as agent (agent.agentId)}
                  <label class="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={handoffs.memberIds.includes(agent.agentId)}
                      onchange={() => handoffs.toggleMember(agent.agentId)}
                    />
                    {agent.displayName}
                  </label>
                {/each}
              </div>
            </fieldset>
          {:else}
            <p class="mt-1 text-xs text-muted-foreground">
              新規: {item.newWorkspace.name} · 担当 {memberNames(item.newWorkspace.memberIds)}
            </p>
            {#if item.newWorkspace.instructions}
              <p class="mt-1 text-muted-foreground">{item.newWorkspace.instructions}</p>
            {/if}
          {/if}
        {:else if item.candidateWorkspaceIds.length > 1}
          <fieldset class="mt-2">
            <legend class="text-xs text-muted-foreground">続けるワークスペースを選択</legend>
            <div class="mt-1 flex flex-col gap-1">
              {#each item.candidateWorkspaceIds as id (id)}
                {const workspace = $derived(handoffs.workspaceInfo(id))}
                <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
                  <input
                    type="radio"
                    name={`handoff-${item.handoffKey}`}
                    checked={handoffs.choiceFor(item) === id}
                    onchange={() => {
                      handoffs.selectedChoices[item.handoffKey] = { revision: item.revision, id }
                    }}
                  />
                  <span>
                    <span class="font-semibold">{handoffs.workspaceName(id)}</span>
                    {#if workspace?.instructions}
                      <span class="block text-muted-foreground">{workspace.instructions}</span>
                    {/if}
                    <span class="block text-muted-foreground">
                      {workspace ? memberNames(workspace.memberIds) : ''}
                      {workspace && activity(workspace) ? ` · ${activity(workspace)}` : ''}
                    </span>
                  </span>
                </label>
              {/each}
            </div>
          </fieldset>
        {:else if item.candidateWorkspaceIds.length === 1}
          {const id = $derived(item.candidateWorkspaceIds[0] ?? '')}
          {const workspace = $derived(handoffs.workspaceInfo(id))}
          <p class="mt-1 text-xs text-muted-foreground">
            {handoffs.workspaceName(id)}
            {workspace ? ` · ${memberNames(workspace.memberIds)}` : ''}
            {workspace && activity(workspace) ? ` · ${activity(workspace)}` : ''}
          </p>
          {#if workspace?.instructions}
            <p class="mt-1 text-muted-foreground">{workspace.instructions}</p>
          {/if}
        {/if}
        <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
        {#if handoffs.draftIsStale(item)}
          <div class="mt-2 text-xs" role="alert">
            <p class="text-destructive">
              別の画面でこの提案が更新されました。最新の内容を読み込んでから確定してください。編集中の内容は破棄されます。
            </p>
          </div>
        {:else if handoffs.error}
          <p class="mt-2 text-xs text-destructive" role="alert">{handoffs.error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          {#if handoffs.draftIsStale(item)}
            <Button size="sm" variant="secondary" onclick={() => handoffs.startEdit(item)}>
              最新の内容を読み込む
            </Button>
          {/if}
          <Button
            size="sm"
            disabled={
              handoffs.busy === item.handoffKey ||
              handoffs.draftIsStale(item) ||
              (item.newWorkspace === undefined &&
                item.candidateWorkspaceIds.length > 1 &&
                handoffs.choiceFor(item) === undefined)
            }
            onclick={() => void handoffs.saveAndConfirm(item)}
          >
            {item.newWorkspace !== undefined
              ? item.action === 'open'
                ? '作成して開く'
                : '作成して投稿'
              : item.action === 'open'
                ? '開く'
                : '投稿する'}
          </Button>
          {#if handoffs.editingKey === item.handoffKey}
            <Button
              size="sm"
              variant="ghost"
              disabled={handoffs.busy === item.handoffKey}
              onclick={handoffs.cancelEdit}
            >
              編集をやめる
            </Button>
          {:else}
            {#if item.action === 'send' && onrewrite}
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  handoffs.busy === item.handoffKey ||
                  (!item.newWorkspace && !handoffs.choiceFor(item))
                }
                onclick={() => {
                  const selected = handoffs.choiceFor(item)
                  onrewrite(
                    item,
                    selected,
                    item.newWorkspace?.name ?? handoffs.workspaceInfo(selected)?.name,
                  )
                }}
              >
                書き直しを頼む
              </Button>
            {/if}
            {#if item.newWorkspace}
              <Button
                size="sm"
                variant="secondary"
                disabled={handoffs.busy === item.handoffKey}
                onclick={() => handoffs.startEdit(item)}
              >
                部屋の設定を編集
              </Button>
            {/if}
          {/if}
          <Button
            size="sm"
            variant="ghost"
            disabled={handoffs.busy === item.handoffKey}
            onclick={() => void handoffs.dismiss(item)}
          >
            ここに残る
          </Button>
        </div>
      {:else if item.state === 'failed'}
        <p class="font-semibold">
          {item.action === 'open' ? '開けませんでした' : '送信できませんでした'}
        </p>
        <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
        <p class="mt-2 text-xs text-destructive">
          {item.error ? formatFailureReason(item.error) : 'もう一度お試しください'}
        </p>
        {#if handoffs.error}
          <p class="mt-2 text-xs text-destructive" role="alert">{handoffs.error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={handoffs.busy === item.handoffKey}
            onclick={() => void handoffs.retry(item)}
          >
            再試行
          </Button>
        </div>
      {:else if item.state === 'opened' || item.state === 'sent'}
        <p class="font-semibold">
          {item.state === 'opened'
            ? `${handoffs.workspaceName(item.resultWorkspaceId)} を開きました`
            : `${handoffs.workspaceName(item.resultWorkspaceId)} に投稿しました`}
        </p>
        {#if item.needsMemberSelection}
          <p class="mt-1 text-muted-foreground" role="status">
            回答するメンバーが決まりませんでした。投稿を開き、宛先を指定して返信してください。
          </p>
        {/if}
        {#if item.destinationLink}
          <a
            class="mt-2 inline-block text-primary underline"
            href={
              handoffs.linkMessageId(item.destinationLink) !== undefined
                ? resolve(
                    `/(app)/workspaces/[workspaceId]?message=${encodeURIComponent(handoffs.linkMessageId(item.destinationLink) ?? '')}`,
                    { workspaceId: handoffs.linkWorkspaceId(item.destinationLink) },
                  )
                : resolve('/(app)/workspaces/[workspaceId]', {
                    workspaceId: handoffs.linkWorkspaceId(item.destinationLink),
                  })
            }
            onclick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return
              event.preventDefault()
              handoffs.openReceipt(item)
            }}
          >
            {item.state === 'opened' ? 'ワークスペースを開く' : '投稿を開く'}
          </a>
        {/if}
      {:else if item.state === 'sending'}
        <p class="text-muted-foreground">{item.action === 'open' ? '開いています…' : '送信中…'}</p>
        <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
        <p class="mt-2 text-xs text-muted-foreground">
          {item.action === 'open'
            ? '終わらない場合は再試行してください。'
            : '終わらない場合は再試行してください。二重に投稿されることはありません。'}
        </p>
        {#if handoffs.error}
          <p class="mt-2 text-xs text-destructive" role="alert">{handoffs.error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={handoffs.busy === item.handoffKey}
            onclick={() => void handoffs.retry(item)}
          >
            再試行
          </Button>
        </div>
      {:else if item.state === 'dismissed'}
        <p class="text-muted-foreground">提案を閉じました</p>
      {/if}
    </section>
  {/each}
</div>
