<script lang="ts">
  import { resolve } from '$app/paths'
  import { SvelteMap } from 'svelte/reactivity'
  import { defaultCredentials } from '#entities/agent/index.js'
  import { readAgain } from '#shared/lib/read-again.js'
  import { settingsHash } from '#shared/lib/settings-route.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, createAgent, credentials, moveAgent } from '../api/settings.remote.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_WORDS,
    confirms,
    credentialName,
    credentialNumbers,
    currentChoice,
    formatTime,
    movesOf,
    requestIds,
    type LifecycleMove,
    SLUG_PATTERN,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    newAgent = false,
    onopen,
  }: {
    /** Opened to create an agent: the name field takes focus. */
    newAgent?: boolean
    /** An agent's name was chosen, to show its details. */
    onopen: (agentId: string) => void
  } = $props()

  const agents = adminAgents()
  const registered = credentials()

  let displayName = $state('')
  let slug = $state('')
  /**
   * The credential chosen for each provider; the newest active one unless the operator picks. A
   * map, because a provider is free text and a plain object would read names like `constructor`.
   */
  const chosen = new SvelteMap<string, string>()
  let creating = $state(false)

  const creations = requestIds()

  const numbers = $derived(credentialNumbers(registered.current ?? []))
  const active = $derived((registered.current ?? []).filter((c) => c.status === 'active'))
  const providers = $derived([...new Set(active.map((c) => c.provider))])
  const defaults = $derived(defaultCredentials(registered.current ?? []))
  /** The credential each provider would use now; missing when the chosen one is gone. */
  const selection = $derived(
    Object.fromEntries(
      providers.map((provider) => {
        const offered = active.filter((c) => c.provider === provider).map((c) => c.credentialId)
        const fallback = defaults[provider]
        const chosenNow = chosen.get(provider)
        const pick =
          chosenNow === undefined && fallback !== undefined
            ? fallback
            : currentChoice(offered, chosenNow)
        return [provider, pick]
      }),
    ),
  )
  const complete = $derived(Object.values(selection).every((id) => id !== undefined))

  async function create(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const credentials: Record<string, string> = {}
    for (const [provider, id] of Object.entries(selection)) if (id) credentials[provider] = id
    const inputs = {
      displayName: displayName.trim(),
      ...(slug.trim() ? { slug: slug.trim() } : {}),
      credentials,
    }
    // The form is locked until the create ends, so clearing it on success drops nothing newer.
    creating = true
    try {
      const created = await report(
        { done: 'エージェントを作りました', failed: 'エージェントを作れませんでした' },
        () => createAgent({ requestId: creations.for(inputs), ...inputs }),
      )
      if (created) {
        creations.done()
        displayName = ''
        slug = ''
      }
    } finally {
      creating = false
    }
  }

  function move(agent: AgentSummary, action: LifecycleMove): Promise<unknown> {
    return report(
      {
        done: `${agent.displayName} を${MOVE_WORDS[action]}しました`,
        failed: `${agent.displayName} を${MOVE_WORDS[action]}できませんでした`,
      },
      () => moveAgent({ agentId: agent.agentId, action }),
    )
  }

  const statusVariant = (agent: AgentSummary) =>
    agent.status === 'active'
      ? 'live'
      : agent.status === 'deleting' || agent.status === 'deleted'
        ? 'destructive'
        : 'neutral'
</script>

<div class="flex flex-col gap-6">
  <Card.Root>
    <Card.Header>
      <Card.Title>新しいエージェント</Card.Title>
    </Card.Header>
    <Card.Content>
      <form class="grid gap-4 sm:grid-cols-2" onsubmit={create}>
        <Field.Root>
          <Field.Label>名前</Field.Label>
          <Input
            name="displayName"
            bind:value={displayName}
            required
            maxlength={100}
            autofocus={newAgent}
            readonly={creating}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>スラッグ</Field.Label>
          <Input
            name="slug"
            bind:value={slug}
            pattern={SLUG_PATTERN}
            maxlength={48}
            readonly={creating}
          />
          <Field.Description>英小文字・数字・ハイフン。省略できます</Field.Description>
        </Field.Root>
        {#each providers as provider (provider)}
          <Field.Root>
            <Field.Label>{provider} の認証情報</Field.Label>
            <Select.Root
              name={`credential-${provider}`}
              value={selection[provider] ?? ''}
              required
              disabled={creating}
              onchange={(event) => chosen.set(provider, event.currentTarget.value)}
            >
              {#if selection[provider] === undefined}
                <Select.Item value="" disabled>選び直してください</Select.Item>
              {/if}
              {#each active.filter((c) => c.provider === provider) as credential (credential.credentialId)}
                <Select.Item value={credential.credentialId}>
                  {credentialName(credential, numbers.get(credential.credentialId))}
                  {formatTime(credential.createdAt)} に登録
                </Select.Item>
              {/each}
            </Select.Root>
          </Field.Root>
        {/each}
        {#if registered.error}
          <div class="sm:col-span-2">
            <ReadFailed
              title="認証情報を読み込めませんでした"
              error={registered.error}
              onretry={() => readAgain(registered)}
            />
          </div>
        {/if}
        <div class="sm:col-span-2">
          <Button
            type="submit"
            disabled={creating || displayName.trim() === '' || !complete || !registered.current}
          >
            作成
          </Button>
        </div>
      </form>
    </Card.Content>
  </Card.Root>

  {#if agents.error}
    <ReadFailed
      title="エージェントを読み込めませんでした"
      error={agents.error}
      onretry={() => readAgain(agents)}
    />
  {/if}

  <Table.Root label="エージェント">
    <Table.Header>
      <Table.Row>
        <Table.Head>名前</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head class="text-end">設定</Table.Head>
        <Table.Head>更新</Table.Head>
        <Table.Head class="text-end">操作</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each agents.current ?? [] as agent (agent.agentId)}
        <Table.Row>
          <Table.Cell>
            <!-- A link, so it also opens in a new tab; a plain click stays in this dialog. -->
            <a
              class="font-semibold underline-offset-4 hover:underline"
              href={resolve(`/${settingsHash({ section: 'agents', agentId: agent.agentId })}`)}
              onclick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
                event.preventDefault()
                onopen(agent.agentId)
              }}
            >
              {agent.displayName}
            </a>
            {@const note = [agent.slug, agent.kind === 'dedicated' ? 'システム' : undefined]
              .filter((part) => part !== undefined && part !== null)
              .join('・')}
            {#if note}
              <div class="mono-xs text-muted-foreground">{note}</div>
            {/if}
          </Table.Cell>
          <Table.Cell>
            <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
            {#if agent.purgeAfter}
              <div class="text-xs text-muted-foreground">{formatTime(agent.purgeAfter)} に削除</div>
            {/if}
          </Table.Cell>
          <Table.Cell class="text-end whitespace-nowrap tabular-nums">
            {agent.appliedVersion} / {agent.desiredVersion}{agent.pending ? '（適用待ち）' : ''}
          </Table.Cell>
          <Table.Cell class="whitespace-nowrap text-muted-foreground tabular-nums"
            >{formatTime(agent.updatedAt)}</Table.Cell
          >
          <Table.Cell>
            <div class="flex justify-end gap-2">
              {#each movesOf(agent) as action (action)}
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
                        <AlertDialog.Action onclick={() => void move(agent, action)}>
                          {MOVE_WORDS[action]}
                        </AlertDialog.Action>
                      </AlertDialog.Footer>
                    </AlertDialog.Content>
                  </AlertDialog.Root>
                {:else}
                  <Button size="sm" variant="secondary" onclick={() => void move(agent, action)}>
                    {MOVE_WORDS[action]}
                  </Button>
                {/if}
              {/each}
            </div>
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
