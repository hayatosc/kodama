<script lang="ts">
  import Clock from '@lucide/svelte/icons/clock'
  import Sparkles from '@lucide/svelte/icons/sparkles'
  import { untrack } from 'svelte'
  import { AgentAvatar, AvatarPicker, agentIdentity, mainAgentOf } from '#entities/agent/index.js'
  import {
    adminAgents,
    agentConfig,
    agentPresets,
    mainAgentState,
    renameAgent,
    setAgentAvatar,
    setMainAgent,
  } from '#features/manage-agent/api/agent-management.remote.js'
  import { presetLook, reportApplyPreset, reportMove } from '#features/manage-agent/index.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { reconciled } from '#shared/lib/reconciled.svelte.js'
  import { issueOf } from '#shared/lib/validation.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { configHistoryPage, rollbackConfig, writeConfig } from '../api/settings.remote.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_CONFIRMATION,
    MOVE_WORDS,
    changedName,
    confirms,
    formatTime,
    movesOf,
    newestAgent,
    olderHistoryBefore,
    olderHistoryCursors,
  } from '../model/admin.js'
  import { editedConfig, reconcileName } from '../model/config-drafts.svelte.js'
  import { report, reportConfigWrite } from '../model/feedback.js'
  import {
    CONFIG_COMMENT_MAX_LENGTH,
    ConfigComment,
    DISPLAY_NAME_MAX_LENGTH,
    DisplayName,
    SettingsJson,
    SLUG_MAX_LENGTH,
    Slug,
  } from '../model/inputs.js'
  import { configReads, readChangedAgent } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { createConfigDrafts } from '../model/config-drafts.svelte.js'
  import type { AgentSummary, AvatarChoice } from '@kodama/agents/protocol'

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
  const { draft, name, nameEdit, avatar, writes } = untrack(() => configDraft(agentId))

  const loaded = $derived(agentConfig(agentId))
  const agents = adminAgents()
  const presetQuery = agentPresets()
  const presets = $derived(presetQuery.error ? [] : (presetQuery.current ?? []))
  let applyingPreset = $state<string | undefined>()
  let hoveredPresetId = $state<string | undefined>()
  const registryRows = $derived(agents.error ? undefined : agents.current)
  const mainState = mainAgentState()
  const isMain = $derived(mainAgentOf(registryRows ?? []) === agentId)
  let mainSaving = $state(false)
  const agent = $derived(
    newestAgent(
      loaded.error ? undefined : loaded.current?.agent,
      registryRows?.find((row) => row.agentId === agentId),
    ),
  )

  const canMakeMain = $derived(!isMain && agent?.kind === 'working' && agent.status === 'active')

  const config = $derived(loaded.error ? undefined : loaded.current?.config)
  let opened: Record<string, number> = $state({})
  let confirmReload = $state(false)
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

  const savedName = $derived.by(() => {
    const newest = agent && newestAgent(agent, name.renamed)
    return newest && { displayName: newest.displayName, slug: newest.slug ?? '' }
  })
  const names = reconciled(() => savedName, reconcileName, nameEdit)
  const displayName = $derived(names.current?.displayName.value ?? '')
  const slug = $derived(names.current?.slug.value ?? '')
  const renameFields = $derived(savedName ? changedName(savedName, { displayName, slug }) : {})
  const displayNameError = $derived(issueOf(DisplayName, displayName))
  const slugError = $derived(slug.trim() === '' ? undefined : issueOf(Slug, slug))
  const canRename = $derived(
    Object.keys(renameFields).length > 0 && !displayNameError && !slugError,
  )

  const edit = $derived(editedConfig(draft.edit, config))
  const dirty = $derived(edit !== undefined && edit.json !== edit.base.json)
  const memoDirty = $derived(edit !== undefined && edit.comment !== '')
  const jsonError = $derived(edit && issueOf(SettingsJson, edit.json))
  const commentError = $derived(edit && issueOf(ConfigComment, edit.comment))
  const stale = $derived(
    edit !== undefined && config !== undefined && edit.base.version !== config.version,
  )

  function editName(field: 'displayName' | 'slug', value: string): void {
    const edits = names.current
    if (edits) names.current = { ...edits, [field]: { ...edits[field], value } }
  }

  function editConfig(change: { json: string } | { comment: string }): void {
    if (edit) draft.edit = { ...edit, ...change }
  }

  function identityOf({ kind, avatar: saved }: AgentSummary, choice?: AvatarChoice) {
    const main = mainAgentOf(registryRows ?? []) === agentId
    return agentIdentity(agentId, { kind, main }, { ...saved, ...choice })
  }

  async function makeMain(): Promise<void> {
    if (mainSaving) return
    const target = agentId
    const current = mainState.current
    mainSaving = true
    try {
      const receipt = await report(
        {
          done: 'メインエージェントに設定しました',
          refused: 'メインエージェントに設定できませんでした',
          unknown: 'メインエージェントに設定できたか分かりません',
        },
        () =>
          setMainAgent({
            agentId: target,
            ...(current?.agentId === undefined ? {} : { expectedAgentId: current.agentId }),
            expectedGeneration: current?.generation ?? 0,
          }),
      )
      if (receipt) await onchanged(target)
      else await Promise.all([readAgain(mainState), readAgain(agents)])
    } finally {
      mainSaving = false
    }
  }

  async function saveAvatar(next: AvatarChoice | null): Promise<void> {
    if (avatar.saving) return
    const target = agentId
    avatar.saving = true
    try {
      const receipt = await report(
        {
          done: 'アバターを変更しました',
          refused: 'アバターを変更できませんでした',
          unknown: 'アバターを変更できたか分かりません',
        },
        () => setAgentAvatar({ agentId: target, avatar: next }),
      )
      await onchanged(target)
      if (receipt) avatar.choice = {}
    } finally {
      avatar.saving = false
    }
  }

  async function rename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (name.saving || !canRename) return
    const target = agentId
    name.saving = true
    try {
      const receipt = await report(
        {
          done: '名前とスラッグを変更しました',
          refused: '名前とスラッグを変更できませんでした',
          unknown: '名前とスラッグを変更できたか分かりません',
        },
        () => renameAgent({ agentId: target, ...renameFields }),
      )
      await onchanged(target)
      if (receipt) {
        names.current = reconcileName(
          { displayName: receipt.displayName, slug: receipt.slug ?? '' },
          undefined,
        )
        name.renamed = receipt
      }
    } finally {
      name.saving = false
    }
  }

  async function reload(): Promise<void> {
    draft.reloading = true
    try {
      await configReads.refresh(agentId)
      if (!loaded.error) {
        writes.discard()
        draft.edit = undefined
      }
    } finally {
      draft.reloading = false
    }
  }

  async function save(): Promise<void> {
    if (!edit || jsonError || commentError) return
    draft.saving = true
    try {
      const inputs = {
        agentId,
        expectedVersion: edit.base.version,
        settingsJson: edit.json,
        ...(edit.comment.trim() ? { comment: edit.comment.trim() } : {}),
      }
      const outcome = await reportConfigWrite(
        () => writeConfig({ requestId: writes.for(inputs), ...inputs }),
        () => onconfigsettled(inputs.agentId),
      )
      if (outcome !== 'unknown') writes.done(inputs)
      if (outcome === 'done') {
        draft.edit = undefined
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
      const outcome = await reportConfigWrite(
        () => rollbackConfig(inputs),
        () => onconfigsettled(inputs.agentId),
      )
      draft.rollback = outcome === 'unknown' ? inputs : undefined
    } finally {
      draft.saving = false
    }
  }

  async function applyPreset(presetId: string): Promise<void> {
    if (applyingPreset !== undefined) return
    applyingPreset = presetId
    try {
      await reportApplyPreset(agentId, { requestId: crypto.randomUUID(), presetId }, async (id) => {
        await onconfigsettled(id)
        await onchanged(id)
      })
    } finally {
      if (applyingPreset === presetId) applyingPreset = undefined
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
      {#if canMakeMain && mainState.error}
        <ReadFailed
          title="メインの設定を読み込めませんでした"
          error={mainState.error}
          onretry={() => readAgain(mainState)}
        />
      {:else if canMakeMain && mainState.current}
        <Button size="sm" variant="secondary" disabled={mainSaving} onclick={() => void makeMain()}>
          メインに設定
        </Button>
      {/if}
      {#each movesOf(agent, registryRows) as action (action)}
        {#if confirms(action)}
          <AlertDialog.Root>
            <AlertDialog.Trigger>{MOVE_WORDS[action]}</AlertDialog.Trigger>
            <AlertDialog.Content>
              <AlertDialog.Header>
                <AlertDialog.Title>
                  {agent.displayName} を{MOVE_WORDS[action]}しますか？
                </AlertDialog.Title>
                <AlertDialog.Description>
                  {MOVE_CONFIRMATION[action]}
                </AlertDialog.Description>
              </AlertDialog.Header>
              <AlertDialog.Footer>
                <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                <AlertDialog.Action
                  onclick={() => agent && void reportMove(agent, action, onchanged)}
                >
                  {MOVE_WORDS[action]}
                </AlertDialog.Action>
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        {:else}
          <Button
            variant="secondary"
            onclick={() => agent && void reportMove(agent, action, onchanged)}
          >
            {MOVE_WORDS[action]}
          </Button>
        {/if}
      {/each}
    </div>

    {#if config && agent.status !== 'deleting' && agent.status !== 'deleted'}
      {const appliedPreset = $derived(config.settings.preset)}
      {const currentPreset = $derived(
        appliedPreset ? presets.find((item) => item.id === appliedPreset.id) : undefined,
      )}
      {#if currentPreset}
        {const preset = $derived(currentPreset)}
        {const hasUpdate = $derived((appliedPreset?.version ?? 0) < preset.version)}
        {const look = $derived(presetLook(preset))}
        {const excited = $derived(hoveredPresetId === preset.id || applyingPreset === preset.id)}
        <Card.Root>
          <Card.Header>
            <Card.Title class="flex items-center gap-2">
              <Sparkles class="size-4" aria-hidden="true" strokeWidth={1.75} />
              プリセット
            </Card.Title>
            <Card.Description>
              このプリセットの最新の指示文・スキル・定期実行を反映できます。モデルと会話履歴は維持されます。設定履歴から戻せるのは指示文やツール設定のみで、上書きされたスキルや追加された定期実行は戻せません。
            </Card.Description>
          </Card.Header>
          <Card.Content>
            <ul class="flex flex-col gap-2.5">
              <li
                class="flex flex-col gap-3 rounded-2xl border p-3.5 transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-sm"
                onmouseenter={() => (hoveredPresetId = preset.id)}
                onmouseleave={() => {
                  if (hoveredPresetId === preset.id) hoveredPresetId = undefined
                }}
                onfocusin={() => (hoveredPresetId = preset.id)}
                onfocusout={() => {
                  if (hoveredPresetId === preset.id) hoveredPresetId = undefined
                }}
              >
                <div class="flex items-start gap-3">
                  <AgentAvatar
                    {...look.identity}
                    pose={excited ? look.hoverPose : look.idlePose}
                    prop={excited ? null : look.prop}
                    size={40}
                    badge={false}
                  />
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm font-semibold">{preset.displayName}</span>
                      <Badge variant="neutral">{preset.tagline}</Badge>
                      {#if hasUpdate}
                        <Badge variant="live">更新あり</Badge>
                      {:else}
                        <Badge variant="neutral">最新</Badge>
                      {/if}
                    </div>
                    <p class="text-xs/relaxed text-muted-foreground">{preset.summary}</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={hasUpdate ? 'primary' : 'secondary'}
                    class="shrink-0 rounded-full px-3"
                    disabled={applyingPreset !== undefined}
                    onclick={() => void applyPreset(preset.id)}
                  >
                    {#if applyingPreset === preset.id}
                      適用中
                    {:else if hasUpdate}
                      最新に更新
                    {:else}
                      再同期
                    {/if}
                  </Button>
                </div>
                {#if preset.highlights.length > 0}
                  <ul class="flex flex-wrap gap-1.5">
                    {#each preset.highlights as highlight (highlight)}
                      <li
                        class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground/80"
                      >
                        {highlight}
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if preset.scheduleSummaries.length > 0}
                  <ul class="flex flex-col gap-1 border-t pt-2">
                    {#each preset.scheduleSummaries as scheduleSummary (scheduleSummary)}
                      <li class="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <Clock
                          class="mt-0.5 size-3 shrink-0"
                          aria-hidden="true"
                          strokeWidth={1.75}
                        />
                        <span>{scheduleSummary}</span>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </li>
            </ul>
          </Card.Content>
        </Card.Root>
      {/if}

      <Card.Root>
        <Card.Header>
          <Card.Title>名前とスラッグ</Card.Title>
        </Card.Header>
        <Card.Content>
          <form class="grid gap-4 sm:grid-cols-2" onsubmit={rename}>
            <Field.Root invalid={displayNameError !== undefined}>
              <Field.Label>名前</Field.Label>
              <Input
                name="displayName"
                bind:value={() => displayName, (value) => editName('displayName', value)}
                required
                maxlength={DISPLAY_NAME_MAX_LENGTH}
                readonly={name.saving}
              />
              <Field.Error message={displayNameError} />
            </Field.Root>
            <Field.Root invalid={slugError !== undefined}>
              <Field.Label>スラッグ</Field.Label>
              <Input
                name="slug"
                bind:value={() => slug, (value) => editName('slug', value)}
                maxlength={SLUG_MAX_LENGTH}
                readonly={name.saving}
              />
              <Field.Description>空欄にするとスラッグを削除します</Field.Description>
              <Field.Error message={slugError} />
            </Field.Root>
            <div class="sm:col-span-2">
              <Button type="submit" variant="secondary" disabled={name.saving || !canRename}>
                変更
              </Button>
            </div>
          </form>
        </Card.Content>
      </Card.Root>

      {#if agent.kind === 'working' && registryRows}
        {const saved = $derived(identityOf(agent))}
        {const identity = $derived(identityOf(agent, avatar.choice))}
        {const changed = $derived(
          identity.color !== saved.color ||
            identity.plumage !== saved.plumage ||
            identity.accessory !== saved.accessory,
        )}
        <Card.Root>
          <Card.Header>
            <Card.Title>アバター</Card.Title>
          </Card.Header>
          <Card.Content class="flex flex-col gap-4">
            <AvatarPicker
              {identity}
              disabled={avatar.saving}
              onpick={(choice) => (avatar.choice = { ...avatar.choice, ...choice })}
            />
            <div class="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={avatar.saving || !changed}
                onclick={() => void saveAvatar({ ...agent.avatar, ...avatar.choice })}
              >
                アバターを変更
              </Button>
              {#if agent.avatar}
                <Button
                  variant="secondary"
                  disabled={avatar.saving}
                  onclick={() => void saveAvatar(null)}
                >
                  初期の姿に戻す
                </Button>
              {/if}
            </div>
          </Card.Content>
        </Card.Root>
      {/if}

      <Card.Root>
        <Card.Header>
          <Card.Title>設定（バージョン {edit?.base.version ?? config.version}）</Card.Title>
          <Card.Description>
            適用済み {agent.appliedVersion} / 最新 {agent.desiredVersion}
          </Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-4">
          {#if stale}
            <Callout.Root>
              <Callout.Title>設定がバージョン {config.version} に更新されています</Callout.Title>
              <Callout.Description>
                編集中の内容はバージョン
                {edit?.base.version} をもとにしています。読み込み直すと最新の設定に置き換わります。
              </Callout.Description>
            </Callout.Root>
          {/if}
          <Field.Root invalid={jsonError !== undefined}>
            <Field.Label>設定（JSON）</Field.Label>
            <Textarea
              class="mono-sm min-h-96"
              bind:value={() => edit?.json ?? '', (json) => editConfig({ json })}
              spellcheck={false}
              readonly={draft.saving || draft.reloading}
            />
            <Field.Error message={jsonError} />
          </Field.Root>
          <Field.Root invalid={commentError !== undefined}>
            <Field.Label>メモ</Field.Label>
            <Input
              name="comment"
              bind:value={() => edit?.comment ?? '', (comment) => editConfig({ comment })}
              maxlength={CONFIG_COMMENT_MAX_LENGTH}
              readonly={draft.saving || draft.reloading}
            />
            <Field.Error message={commentError} />
          </Field.Root>
          <div class="flex gap-2">
            <Button
              disabled={
                !dirty ||
                jsonError !== undefined ||
                commentError !== undefined ||
                draft.saving ||
                draft.reloading
              }
              onclick={() => void save()}
            >
              新しいバージョンとして保存
            </Button>
            {#if dirty || (stale && memoDirty)}
              <AlertDialog.Root bind:open={confirmReload}>
                <AlertDialog.Trigger variant="ghost" disabled={draft.saving || draft.reloading}>
                  読み込み直す
                </AlertDialog.Trigger>
                <AlertDialog.Content>
                  <AlertDialog.Header>
                    <AlertDialog.Title>
                      編集中の内容を破棄して読み込み直しますか？
                    </AlertDialog.Title>
                    <AlertDialog.Description>
                      保存していないJSONの編集とメモは破棄され、最新の設定に置き換わります。破棄した内容は元に戻りません。
                    </AlertDialog.Description>
                  </AlertDialog.Header>
                  <AlertDialog.Footer>
                    <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                    <AlertDialog.Action onclick={() => void reload()}>
                      読み込み直す
                    </AlertDialog.Action>
                  </AlertDialog.Footer>
                </AlertDialog.Content>
              </AlertDialog.Root>
            {:else}
              <Button
                variant="ghost"
                disabled={draft.saving || draft.reloading || (!dirty && !stale)}
                onclick={() => void reload()}
              >
                読み込み直す
              </Button>
            {/if}
          </div>
        </Card.Content>
      </Card.Root>

      {#if draft.rollback}
        {const retry = $derived(draft.rollback)}
        <Callout.Root variant="destructive">
          <Callout.Title>バージョン {retry.toVersion} の内容に戻せたか分かりません</Callout.Title>
          <Callout.Description>通信が途切れ、結果を受け取れませんでした。</Callout.Description>
          <div class="col-start-2 mt-2 flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={draft.saving}
              onclick={() => void rollback(retry.toVersion)}
            >
              もう一度実行
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={draft.saving}
              onclick={() => (draft.rollback = undefined)}
            >
              閉じる
            </Button>
          </div>
        </Callout.Root>
      {/if}
      <Table.Root label="バージョン履歴" class="@max-sm:block">
        <Table.Header class="@max-sm:hidden">
          <Table.Row>
            <Table.Head class="text-end">バージョン</Table.Head>
            <Table.Head>日時</Table.Head>
            <Table.Head>変更元</Table.Head>
            <Table.Head>メモ</Table.Head>
            <Table.Head class="text-end">戻す</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-3">
          {#each versions as version (version.version)}
            <Table.Row class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4">
              <Table.Cell
                class="text-end tabular-nums @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:text-start"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">バージョン</span>
                {version.version}
              </Table.Cell>
              <Table.Cell
                class="whitespace-nowrap tabular-nums @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">日時</span>
                {formatTime(version.createdAt)}
              </Table.Cell>
              <Table.Cell
                class="whitespace-nowrap @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">変更元</span>
                {version.source === 'operator' ? '手動' : 'システム'}
              </Table.Cell>
              <Table.Cell
                class="min-w-48 @max-sm:block @max-sm:min-w-0 @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">メモ</span>
                {version.comment ?? ''}
              </Table.Cell>
              <Table.Cell
                class="text-end @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2 @max-sm:text-start"
              >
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
