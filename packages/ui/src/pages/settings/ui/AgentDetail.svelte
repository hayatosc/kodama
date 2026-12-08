<script lang="ts">
  import { untrack } from 'svelte'
  import { readAgain } from '#shared/lib/read-again.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import {
    adminAgents,
    agentConfig,
    configHistoryPage,
    renameAgent,
    rollbackConfig,
    writeConfig,
  } from '../api/settings.remote.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_WORDS,
    changedName,
    confirms,
    formatTime,
    movesOf,
    newestAgent,
    olderHistoryBefore,
    olderHistoryCursors,
    SLUG_PATTERN,
  } from '../model/admin.js'
  import { report, reportConfigWrite } from '../model/feedback.js'
  import { reportMove } from '../model/lifecycle.js'
  import { configReads, readChangedAgent } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { createConfigDrafts } from '../model/config-drafts.svelte.js'

  let {
    agentId,
    configDraft,
    onconfigsettled,
    onchanged,
  }: {
    agentId: string
    onconfigsettled: (id: string) => Promise<void>
    configDraft: ReturnType<typeof createConfigDrafts>
    onchanged: (id: string) => Promise<void>
  } = $props()
  const { draft, writes } = untrack(() => configDraft(agentId))

  const loaded = $derived(agentConfig(agentId))
  const agents = adminAgents()
  // A failed refresh retains its previous current value, including stale lifecycle actions.
  const registryRows = $derived(agents.error ? undefined : agents.current)
  const agent = $derived(
    newestAgent(
      loaded.error ? undefined : loaded.current?.agent,
      registryRows?.find((row) => row.agentId === agentId),
    ),
  )

  const config = $derived(loaded.error ? undefined : loaded.current?.config)
  /** How many older pages of versions were opened, by agent, so another agent starts from one. */
  let opened: Record<string, number> = $state({})
  const olderPages = $derived(
    olderHistoryCursors(
      loaded.current?.history ?? [],
      (before) => configHistoryPage({ agentId, before }).current,
      opened[agentId] ?? 0,
    ).map((before) => configHistoryPage({ agentId, before })),
  )
  const versions = $derived([
    ...(loaded.current?.history ?? []),
    ...olderPages.flatMap((page) => page.current ?? []),
  ])
  const olderFailed = $derived(olderPages.find((page) => page.error !== undefined))
  const nextBefore = $derived.by(() => {
    const last = olderPages.at(-1)
    if (last === undefined) return olderHistoryBefore(loaded.current?.history ?? [])
    return last.current === undefined ? undefined : olderHistoryBefore(last.current)
  })

  let displayName = $state('')
  let slug = $state('')
  /** The name and slug as last loaded, so a refresh replaces only a field left unedited. */
  let named: { displayName: string; slug: string } | undefined = $state.raw()
  const renameFields = $derived(named ? changedName(named, { displayName, slug }) : {})
  const canRename = $derived(Object.keys(renameFields).length > 0)
  let renaming = $state(false)

  function loadName(next: { displayName: string; slug: string }, force: boolean): void {
    if (force || !named || displayName === named.displayName) displayName = next.displayName
    if (force || !named || slug === named.slug) slug = next.slug
    named = next
  }

  $effect(() => {
    if (!agent) return
    const next = { displayName: agent.displayName, slug: agent.slug ?? '' }
    untrack(() => loadName(next, false))
  })

  $effect(() => {
    if (!config) return
    if (draft.base?.version === config.version) return
    if (draft.base && (draft.json !== draft.base.json || draft.comment)) return
    const json = JSON.stringify(config.settings, null, 2)
    draft.json = json
    draft.base = { version: config.version, json }
  })

  const dirty = $derived(draft.base !== undefined && draft.json !== draft.base.json)
  const stale = $derived(
    draft.base !== undefined && config !== undefined && draft.base.version !== config.version,
  )

  async function rename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (renaming || !canRename) return
    const target = agentId
    renaming = true
    try {
      const receipt = await report(
        {
          done: '名前とスラッグを変更しました',
          failed: '名前とスラッグを変更したか確認できませんでした',
        },
        () => renameAgent({ agentId: target, ...renameFields }),
      )
      await onchanged(target)
      const current = newestAgent(agent, receipt)
      if (current)
        loadName(
          { displayName: current.displayName, slug: current.slug ?? '' },
          receipt !== undefined,
        )
    } finally {
      renaming = false
    }
  }

  async function reload(): Promise<void> {
    draft.reloading = true
    try {
      await configReads.refresh(agentId)
      if (!loaded.error) {
        writes.discard()
        draft.base = undefined
        draft.comment = ''
      }
    } finally {
      draft.reloading = false
    }
  }

  async function save(): Promise<void> {
    if (!draft.base) return
    // The editor is locked until the write ends, so nothing typed meanwhile is lost.
    draft.saving = true
    try {
      const inputs = {
        agentId,
        expectedVersion: draft.base.version,
        settingsJson: draft.json,
        ...(draft.comment.trim() ? { comment: draft.comment.trim() } : {}),
      }
      const saved = await reportConfigWrite(
        () => writeConfig({ requestId: writes.for(inputs), ...inputs }),
        () => onconfigsettled(inputs.agentId),
      )
      if (saved) {
        writes.done(inputs)
        draft.base = undefined
        draft.comment = ''
      }
    } finally {
      draft.saving = false
    }
  }

  async function rollback(toVersion: number): Promise<void> {
    if (!config || draft.saving) return
    const inputs = draft.rollback ?? {
      agentId,
      toVersion,
      expectedVersion: config.version,
      requestId: crypto.randomUUID(),
    }
    draft.saving = true
    try {
      const confirmed = await reportConfigWrite(
        () => rollbackConfig(inputs),
        () => onconfigsettled(inputs.agentId),
      )
      draft.rollback = confirmed ? undefined : inputs
    } finally {
      draft.saving = false
    }
  }
</script>

<div class="flex flex-col gap-6">
  <div class="flex items-center gap-3">
    <h4 class="type-2xl flex-1 truncate font-semibold">{agent?.displayName ?? 'エージェント'}</h4>
    {#if agent}
      <Badge variant={agent.status === 'active' ? 'live' : 'neutral'}>
        {LIFECYCLE_WORDS[agent.status]}
      </Badge>
    {/if}
  </div>

  {#if loaded.error}
    <ReadFailed
      title="このエージェントを読み込めませんでした"
      error={loaded.error}
      onretry={() => readChangedAgent(agentId)}
    />
  {/if}

  {#if agent}
    {#if agent.status === 'deleting'}
      <Callout.Root variant="destructive">
        <Callout.Title>削除予定です</Callout.Title>
        <Callout.Description>
          {formatTime(agent.purgeAfter)} 以降の定期処理で、設定・記憶・履歴・ファイルを削除します。
        </Callout.Description>
      </Callout.Root>
    {/if}

    <div class="flex flex-wrap gap-2">
      {#each movesOf(agent, registryRows) as action (action)}
        {#if confirms(action)}
          <AlertDialog.Root>
            <AlertDialog.Trigger>{MOVE_WORDS[action]}</AlertDialog.Trigger>
            <AlertDialog.Content>
              <AlertDialog.Header>
                <AlertDialog.Title
                  >{agent.displayName} を{MOVE_WORDS[action]}しますか？</AlertDialog.Title
                >
                <AlertDialog.Description>
                  {action === 'delete'
                    ? '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
                    : '実行を止めます。履歴・記憶・設定は残り、あとで復元できます。'}
                </AlertDialog.Description>
              </AlertDialog.Header>
              <AlertDialog.Footer>
                <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                <AlertDialog.Action
                  onclick={() => agent && void reportMove(agent, action, onchanged)}
                  >{MOVE_WORDS[action]}</AlertDialog.Action
                >
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        {:else}
          <Button
            variant="secondary"
            onclick={() => agent && void reportMove(agent, action, onchanged)}
            >{MOVE_WORDS[action]}</Button
          >
        {/if}
      {/each}
    </div>

    {#if config && agent.status !== 'deleting' && agent.status !== 'deleted'}
      <Card.Root>
        <Card.Header>
          <Card.Title>名前とスラッグ</Card.Title>
        </Card.Header>
        <Card.Content>
          <form class="grid gap-4 sm:grid-cols-2" onsubmit={rename}>
            <Field.Root>
              <Field.Label>名前</Field.Label>
              <Input
                name="displayName"
                bind:value={displayName}
                required
                maxlength={100}
                readonly={renaming}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>スラッグ</Field.Label>
              <Input
                name="slug"
                bind:value={slug}
                pattern={SLUG_PATTERN}
                maxlength={48}
                readonly={renaming}
              />
              <Field.Description>空欄にするとスラッグを削除します</Field.Description>
            </Field.Root>
            <div class="sm:col-span-2">
              <Button type="submit" variant="secondary" disabled={renaming || !canRename}
                >変更</Button
              >
            </div>
          </form>
        </Card.Content>
      </Card.Root>

      <Card.Root>
        <Card.Header>
          <Card.Title>設定（バージョン {draft.base?.version ?? config.version}）</Card.Title>
          <Card.Description>
            適用済み {agent.appliedVersion} / 最新 {agent.desiredVersion}
          </Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-4">
          {#if stale}
            <Callout.Root>
              <Callout.Title>最新の設定はバージョン {config.version} です</Callout.Title>
              <Callout.Description>
                前の保存を確認できなかった場合は、同じ内容のまま再送できます。編集内容を破棄するには読み込み直してください。
              </Callout.Description>
            </Callout.Root>
          {/if}
          <Field.Root>
            <Field.Label>設定（JSON）</Field.Label>
            <Textarea
              class="mono-sm min-h-96"
              bind:value={draft.json}
              spellcheck={false}
              readonly={draft.saving || draft.reloading}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>メモ</Field.Label>
            <Input
              name="comment"
              bind:value={draft.comment}
              maxlength={200}
              readonly={draft.saving || draft.reloading}
            />
          </Field.Root>
          <div class="flex gap-2">
            <Button disabled={!dirty || draft.saving || draft.reloading} onclick={() => void save()}
              >新しいバージョンとして保存</Button
            >
            <Button
              variant="ghost"
              disabled={draft.saving || draft.reloading || (!dirty && !stale)}
              onclick={() => void reload()}
            >
              読み込み直す
            </Button>
          </div>
        </Card.Content>
      </Card.Root>

      {#if draft.rollback}
        {@const retry = draft.rollback}
        <Callout.Root>
          <Callout.Title
            >バージョン {retry.toVersion} の内容に戻したか確認できませんでした</Callout.Title
          >
          <Callout.Description>
            <Button
              variant="secondary"
              disabled={draft.saving}
              onclick={() => void rollback(retry.toVersion)}>同じ操作を再送</Button
            >
            <Button
              variant="ghost"
              disabled={draft.saving}
              onclick={() => (draft.rollback = undefined)}>再送を取りやめる</Button
            >
          </Callout.Description>
        </Callout.Root>
      {/if}
      <Table.Root label="バージョン履歴">
        <Table.Header>
          <Table.Row>
            <Table.Head class="text-end">バージョン</Table.Head>
            <Table.Head>日時</Table.Head>
            <Table.Head>変更元</Table.Head>
            <Table.Head>メモ</Table.Head>
            <Table.Head class="text-end">戻す</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each versions as version (version.version)}
            <Table.Row>
              <Table.Cell class="text-end tabular-nums">{version.version}</Table.Cell>
              <Table.Cell class="whitespace-nowrap tabular-nums"
                >{formatTime(version.createdAt)}</Table.Cell
              >
              <Table.Cell class="whitespace-nowrap"
                >{version.source === 'operator' ? '手動' : 'システム'}</Table.Cell
              >
              <Table.Cell class="min-w-48">{version.comment ?? ''}</Table.Cell>
              <Table.Cell class="text-end">
                {#if version.version !== config.version}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={draft.saving || draft.reloading || Boolean(draft.rollback)}
                    onclick={() => void rollback(version.version)}
                  >
                    この内容に戻す
                  </Button>
                {/if}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
      {#if olderFailed}
        <ReadFailed
          title="古いバージョンを読み込めませんでした"
          error={olderFailed.error}
          onretry={() => readAgain(olderFailed)}
        />
      {:else if nextBefore !== undefined}
        <div class="flex items-center gap-3">
          <p class="text-sm text-muted-foreground">さらに古いバージョンがあります。</p>
          <Button
            variant="secondary"
            onclick={() => (opened = { ...opened, [agentId]: olderPages.length + 1 })}
          >
            さらに読み込む
          </Button>
        </div>
      {/if}
    {/if}
  {/if}
</div>
