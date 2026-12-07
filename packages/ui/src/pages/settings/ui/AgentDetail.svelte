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
    moveAgent,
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
    olderHistoryBefore,
    olderHistoryCursors,
    requestIds,
    type LifecycleMove,
    SLUG_PATTERN,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import { configReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'

  let { agentId, oncommitted }: { agentId: string; oncommitted: (id: string) => Promise<void> } =
    $props()
  const writes = requestIds()
  const rollbacks = requestIds()

  const loaded = $derived(agentConfig(agentId))
  const agents = adminAgents()
  const agent = $derived(loaded.current?.agent)
  const config = $derived(loaded.current?.config)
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
  let settingsJson = $state('')
  let comment = $state('')
  /** The version the editor holds, so a newer one replaces it only when nothing was edited. */
  let editing: { version: number; json: string } | undefined = $state()
  /** The name and slug as last loaded, so a refresh replaces only a field left unedited. */
  let named: { displayName: string; slug: string } | undefined = $state.raw()
  const renameFields = $derived(named ? changedName(named, { displayName, slug }) : {})
  const canRename = $derived(Object.keys(renameFields).length > 0)
  let saving = $state(false)
  let renaming = $state(false)
  let reloading = $state(false)

  function loadName(next: { displayName: string; slug: string }, force: boolean): void {
    if (force || !named || displayName === named.displayName) displayName = next.displayName
    if (force || !named || slug === named.slug) slug = next.slug
    named = next
  }

  $effect(() => {
    const current = loaded.current
    if (!current) return
    const next = { displayName: current.agent.displayName, slug: current.agent.slug ?? '' }
    untrack(() => loadName(next, false))
  })

  $effect(() => {
    if (!config) return
    if (editing?.version === config.version) return
    if (editing && settingsJson !== editing.json) return
    const json = JSON.stringify(config.settings, null, 2)
    settingsJson = json
    editing = { version: config.version, json }
  })

  const dirty = $derived(editing !== undefined && settingsJson !== editing.json)
  const stale = $derived(
    editing !== undefined && config !== undefined && editing.version !== config.version,
  )

  async function rename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!canRename) return
    // The fields are locked until the rename ends, so its reply replaces nothing typed meanwhile.
    renaming = true
    try {
      const renamed = await report(
        { done: '名前とスラッグを変更しました', failed: '名前とスラッグを変更できませんでした' },
        () => renameAgent({ agentId, ...renameFields }),
        () => oncommitted(agentId),
      )
      if (renamed) loadName({ displayName: renamed.displayName, slug: renamed.slug ?? '' }, true)
    } finally {
      renaming = false
    }
  }

  async function reload(): Promise<void> {
    reloading = true
    try {
      await configReads.refresh(agentId)
      if (!loaded.error) editing = undefined
    } finally {
      reloading = false
    }
  }

  async function save(): Promise<void> {
    if (!editing) return
    // The editor is locked until the write ends, so nothing typed meanwhile is lost.
    saving = true
    try {
      const inputs = {
        agentId,
        expectedVersion: editing.version,
        settingsJson,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }
      const saved = await report(
        { done: '新しいバージョンを保存しました', failed: '保存できませんでした' },
        () => writeConfig({ requestId: writes.for(inputs), ...inputs }),
        () => oncommitted(agentId),
      )
      if (saved) {
        writes.done()
        editing = undefined
        comment = ''
      }
    } finally {
      saving = false
    }
  }

  function move(action: LifecycleMove): Promise<unknown> {
    return report(
      { done: `${MOVE_WORDS[action]}しました`, failed: `${MOVE_WORDS[action]}できませんでした` },
      () => moveAgent({ agentId, action }),
      () => oncommitted(agentId),
    )
  }

  async function rollback(toVersion: number): Promise<void> {
    const inputs = { agentId, toVersion, expectedVersion: config?.version ?? 0 }
    const done = await report(
      { done: `バージョン ${toVersion} の内容に戻しました`, failed: '戻せませんでした' },
      () => rollbackConfig({ requestId: rollbacks.for(inputs), ...inputs }),
      () => oncommitted(agentId),
    )
    if (done) rollbacks.done()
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
      onretry={() => configReads.refresh(agentId)}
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
      {#each movesOf(agent, agents.current) as action (action)}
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
                <AlertDialog.Action onclick={() => void move(action)}
                  >{MOVE_WORDS[action]}</AlertDialog.Action
                >
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        {:else}
          <Button variant="secondary" onclick={() => void move(action)}>{MOVE_WORDS[action]}</Button
          >
        {/if}
      {/each}
    </div>

    {#if config}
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
          <Card.Title>設定（バージョン {editing?.version ?? config.version}）</Card.Title>
          <Card.Description>
            適用済み {agent.appliedVersion} / 最新 {agent.desiredVersion}
          </Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-4">
          {#if stale}
            <Callout.Root>
              <Callout.Title>別の場所でバージョン {config.version} が保存されました</Callout.Title>
              <Callout.Description>
                このまま保存すると競合します。編集内容を破棄して読み込み直してください。
              </Callout.Description>
            </Callout.Root>
          {/if}
          <Field.Root>
            <Field.Label>設定（JSON）</Field.Label>
            <Textarea
              class="mono-sm min-h-96"
              bind:value={settingsJson}
              spellcheck={false}
              readonly={saving || reloading}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>メモ</Field.Label>
            <Input
              name="comment"
              bind:value={comment}
              maxlength={200}
              readonly={saving || reloading}
            />
          </Field.Root>
          <div class="flex gap-2">
            <Button disabled={!dirty || saving || reloading} onclick={() => void save()}
              >新しいバージョンとして保存</Button
            >
            <Button
              variant="ghost"
              disabled={saving || reloading || (!dirty && !stale)}
              onclick={() => void reload()}
            >
              読み込み直す
            </Button>
          </div>
        </Card.Content>
      </Card.Root>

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
                  <Button size="sm" variant="ghost" onclick={() => void rollback(version.version)}>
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
