<script lang="ts">
  import Sparkles from '@lucide/svelte/icons/sparkles'
  import { untrack } from 'svelte'
  import * as v from 'valibot'
  import { AvatarPicker, agentIdentity, mainAgentOf } from '#entities/agent/index.js'
  import {
    adminAgents,
    agentConfig,
    agentPresets,
    mainAgentState,
    renameAgent,
    rollbackConfig,
    setAgentAvatar,
    setMainAgent,
  } from '#features/manage-agent/api/agent-management.remote.js'
  import { AgentActions, AgentPresetCard, reportApplyPreset } from '#features/manage-agent/index.js'
  import { LIFECYCLE_WORDS, newestAgent } from '#features/manage-agent/model/agent.js'
  import { changedName } from '#features/manage-agent/model/name.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { reconciled } from '#shared/lib/reconciled.svelte.js'
  import { issueOf, lengthIssue } from '#shared/lib/validation.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { configHistoryPage, writeConfig } from '../api/settings.remote.js'
  import {
    changedSettings,
    versionNote,
    formatTime,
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
    SYSTEM_PROMPT_MAX_LENGTH,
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
  const presetQuery = $derived(loaded.current?.config?.settings.preset ? agentPresets() : undefined)
  const presets = $derived(presetQuery?.current ?? [])
  let applyingPreset = $state<string | undefined>()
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
  let restore = $state<{ from: number; to: number; changes: string[] }>()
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

  const savedName = $derived(agent && newestAgent(agent, name.renamed)?.displayName)
  const names = reconciled(() => savedName, reconcileName, nameEdit)
  const displayName = $derived(names.current?.value ?? '')
  const nextName = $derived(changedName(names.current?.base, displayName))
  const displayNameError = $derived(names.current && issueOf(DisplayName, displayName))

  function editName(value: string): void {
    if (names.current) names.current = { ...names.current, value }
  }

  const edit = $derived(editedConfig(draft.edit, config))
  const dirty = $derived(edit !== undefined && edit.json !== edit.base.json)
  const memoDirty = $derived(edit !== undefined && edit.comment !== '')
  const parsed = $derived(v.safeParse(SettingsJson, edit?.json))
  const settings = $derived(parsed.success ? parsed.output : undefined)
  const jsonError = $derived.by(() => {
    if (!edit) return undefined
    if (!parsed.success) return parsed.issues[0].message
    const prompt = parsed.output.systemPrompt
    if (typeof prompt !== 'string') return 'systemPrompt に指示文を入力してください。'
    const tooLong = lengthIssue(prompt, SYSTEM_PROMPT_MAX_LENGTH)
    if (tooLong) return `指示は${tooLong}`
    return undefined
  })
  const commentError = $derived(edit && issueOf(ConfigComment, edit.comment))
  const stale = $derived(
    edit !== undefined && config !== undefined && edit.base.version !== config.version,
  )

  function editConfig(change: { json: string } | { comment: string }): void {
    if (edit) draft.edit = { ...edit, ...change }
  }

  function changePrompt(systemPrompt: string): void {
    if (!settings || settings.systemPrompt === systemPrompt) return
    editConfig({ json: JSON.stringify({ ...settings, systemPrompt }, null, 2) })
  }

  function identityOf({ kind, avatar: saved }: AgentSummary, choice?: AvatarChoice) {
    return agentIdentity(agentId, { kind, main: isMain }, { ...saved, ...choice })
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
          answerWithin(
            setMainAgent({
              agentId: target,
              ...(current?.agentId === undefined ? {} : { expectedAgentId: current.agentId }),
              expectedGeneration: current?.generation ?? 0,
            }),
          ),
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
        () => answerWithin(setAgentAvatar({ agentId: target, avatar: next })),
      )
      await onchanged(target)
      if (receipt) avatar.choice = {}
    } finally {
      avatar.saving = false
    }
  }

  async function rename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const next = nextName
    if (name.saving || !next || displayNameError) return
    const target = agentId
    name.saving = true
    try {
      const receipt = await report(
        {
          done: '名前を変更しました',
          refused: '名前を変更できませんでした',
          unknown: '名前を変更できたか分かりません',
        },
        () => answerWithin(renameAgent({ agentId: target, displayName: next })),
      )
      await onchanged(target)
      if (receipt) {
        name.renamed = receipt
        if (savedName !== undefined) names.current = reconcileName(savedName, undefined)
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
    const inputs = { agentId, presetId }
    try {
      const applied = await reportApplyPreset(
        agentId,
        { requestId: writes.for(inputs), presetId },
        async (id) => {
          await onconfigsettled(id)
          await onchanged(id)
        },
      )
      if (applied) writes.done(inputs)
    } finally {
      if (applyingPreset === presetId) applyingPreset = undefined
    }
  }
</script>

<div class="flex flex-col gap-6">
  <div class="flex items-start gap-3">
    <h4 class="type-2xl min-w-0 flex-1 font-semibold wrap-anywhere">
      {agent?.displayName ?? 'エージェント'}
    </h4>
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
      <AgentActions {agent} agents={registryRows} {onchanged} />
    </div>

    {#if config && agent.status !== 'deleting' && agent.status !== 'deleted'}
      <form onsubmit={rename}>
        <Field.Root invalid={displayNameError !== undefined}>
          <Field.Label>名前</Field.Label>
          <div class="flex items-center gap-2">
            <Input
              name="displayName"
              bind:value={() => displayName, editName}
              required
              autocomplete="off"
              maxlength={DISPLAY_NAME_MAX_LENGTH}
              readonly={name.saving}
            />
            <Button
              class="pointer-coarse:h-12"
              type="submit"
              variant="secondary"
              disabled={name.saving || !nextName || !!displayNameError}
            >
              {name.saving ? '変更中' : '変更'}
            </Button>
          </div>
          <Field.Error message={displayNameError} />
        </Field.Root>
      </form>

      {const appliedPreset = $derived(config.settings.preset)}
      {const currentPreset = $derived(
        appliedPreset ? presets.find((item) => item.id === appliedPreset.id) : undefined,
      )}
      {#if currentPreset}
        {const preset = $derived(currentPreset)}
        {const hasUpdate = $derived((appliedPreset?.version ?? 0) < preset.version)}
        <section class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <Sparkles class="size-4" aria-hidden="true" strokeWidth={1.75} />
            <h4 class="font-semibold">プリセット</h4>
            <Badge variant={hasUpdate ? 'live' : 'neutral'}>
              {hasUpdate ? '更新あり' : '最新'}
            </Badge>
          </div>
          <AgentPresetCard {preset} heading="h5" pending={applyingPreset === preset.id}>
            <AlertDialog.Root>
              <AlertDialog.Trigger
                variant={hasUpdate ? 'primary' : 'secondary'}
                class="rounded-full px-4"
                disabled={applyingPreset !== undefined || draft.saving || draft.reloading}
              >
                {applyingPreset ? '適用中' : hasUpdate ? '最新に更新' : '再同期'}
              </AlertDialog.Trigger>
              <AlertDialog.Content>
                <AlertDialog.Header>
                  <AlertDialog.Title>
                    「{preset.displayName}」を{hasUpdate ? '更新' : '再同期'}しますか？
                  </AlertDialog.Title>
                  <AlertDialog.Description>
                    最新の指示とスキル、予約を反映します。モデルと会話履歴は残ります。上書きしたスキルと追加した予約は設定履歴からは戻せません。
                  </AlertDialog.Description>
                </AlertDialog.Header>
                <AlertDialog.Footer>
                  <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                  <AlertDialog.Action onclick={() => void applyPreset(preset.id)}>
                    {hasUpdate ? '更新する' : '再同期する'}
                  </AlertDialog.Action>
                </AlertDialog.Footer>
              </AlertDialog.Content>
            </AlertDialog.Root>
          </AgentPresetCard>
        </section>
      {/if}

      <Card.Root>
        <Card.Header>
          <Card.Title>設定（バージョン {edit?.base.version ?? config.version}）</Card.Title>
          <Card.Description>
            {agent.pending
              ? `バージョン ${agent.desiredVersion} の適用待ち（今はバージョン ${agent.appliedVersion} で動作中）`
              : `バージョン ${agent.appliedVersion} で動作中`}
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
          {#if edit}
            {const advanced = $derived(draft.advanced || !settings)}
            <Field.Root invalid={jsonError !== undefined}>
              <div class="flex flex-wrap items-center justify-between gap-1">
                <Field.Label>{advanced ? '設定（JSON）' : 'エージェントへの指示'}</Field.Label>
                <Button
                  size="sm"
                  variant="ghost"
                  class="text-muted-foreground"
                  disabled={draft.saving || draft.reloading || (advanced && !!jsonError)}
                  onclick={() => (draft.advanced = !advanced)}
                >
                  {advanced ? '指示の編集に戻る' : 'JSONで編集'}
                </Button>
              </div>
              {#if advanced}
                <Textarea
                  class="mono-sm max-h-[60dvh] min-h-48 scrollbar-thin"
                  bind:value={() => edit?.json ?? '', (json) => editConfig({ json })}
                  spellcheck={false}
                  readonly={draft.saving || draft.reloading}
                />
              {:else}
                <Textarea
                  class="min-h-28 scrollbar-thin"
                  placeholder="役割や、回答するときに守ってほしいことを入力"
                  bind:value={() => settings?.systemPrompt ?? '', changePrompt}
                  readonly={draft.saving || draft.reloading}
                />
              {/if}
              <Field.Error message={jsonError} />
            </Field.Root>
          {/if}
          <Field.Root invalid={commentError !== undefined}>
            <Field.Label>メモ</Field.Label>
            <Input
              name="comment"
              placeholder="変更した理由など（任意）"
              bind:value={() => edit?.comment ?? '', (comment) => editConfig({ comment })}
              maxlength={CONFIG_COMMENT_MAX_LENGTH}
              readonly={draft.saving || draft.reloading}
            />
            <Field.Error message={commentError} />
          </Field.Root>
          <div class="flex flex-wrap gap-2">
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
                      保存していない設定の変更とメモは破棄され、最新の設定に置き換わります。破棄した内容は元に戻りません。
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
      <Table.Records
        label="バージョン履歴"
        columns={[
          { label: 'バージョン', class: 'w-24 text-end' },
          { label: '日時', class: 'w-40' },
          { label: '変更元', class: 'w-20' },
          'メモ',
          { label: '戻す', class: 'w-36 text-end' },
        ]}
      >
        {#each versions as version (version.version)}
          <Table.Record>
            <Table.RecordCell label="バージョン" class="text-end tabular-nums">
              {version.version}
            </Table.RecordCell>
            <Table.RecordCell label="日時" class="tabular-nums">
              {formatTime(version.createdAt)}
            </Table.RecordCell>
            <Table.RecordCell label="変更元">
              {version.source === 'operator' ? '手動' : 'システム'}
            </Table.RecordCell>
            {const note = $derived(versionNote(version))}
            <Table.RecordCell label="メモ" blank={!note}>
              <Folded class="max-h-[6lh]" buttonClass="mx-0">{note}</Folded>
            </Table.RecordCell>
            <Table.RecordCell kind="actions">
              {#if version.version !== config.version}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={draft.saving || draft.reloading || Boolean(draft.rollback)}
                  aria-haspopup="dialog"
                  onclick={() => {
                    if (!config) return
                    restore = {
                      from: config.version,
                      to: version.version,
                      changes: changedSettings(config.settings, version.settings),
                    }
                  }}
                >
                  この内容に戻す
                </Button>
              {/if}
            </Table.RecordCell>
          </Table.Record>
        {/each}
      </Table.Records>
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

      <AlertDialog.Root
        bind:open={
          () => restore !== undefined,
          (open) => {
            if (!open) restore = undefined
          }
        }
      >
        {#if restore}
          {const { from, to, changes } = $derived(restore)}
          <AlertDialog.Content>
            <AlertDialog.Header>
              <AlertDialog.Title>バージョン {to} の設定に戻しますか？</AlertDialog.Title>
              <AlertDialog.Description>
                {#if config.version !== from}
                  確認中に設定が更新されました。履歴を確認してからもう一度お試しください。
                {:else}
                  {changes.length
                    ? `変更する項目は${changes.join('、')}です。`
                    : '現在の設定と同じ内容です。'}
                  新しいバージョンとして保存します。会話や記憶はそのまま残ります。
                {/if}
              </AlertDialog.Description>
            </AlertDialog.Header>
            <AlertDialog.Footer>
              <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
              <AlertDialog.Action
                disabled={config.version !== from}
                onclick={() => void rollback(to)}
              >
                設定を戻す
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        {/if}
      </AlertDialog.Root>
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
  {#if !loaded.error && loaded.current === undefined}
    <Loading label="エージェントを読み込んでいます…" onretry={() => readAgain(loaded)} />
  {/if}
</div>
