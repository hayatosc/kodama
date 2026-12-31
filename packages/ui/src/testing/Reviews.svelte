<script lang="ts">
  import { Composer } from '#features/compose-message/index.js'
  import { applyEvent, emptyLive } from '#pages/workspace/model/transcript.js'
  import Reviews, { initialReviewList } from '#pages/workspace/ui/Reviews.svelte'
  import Transcript from '#pages/workspace/ui/Transcript.svelte'
  import Workspace from '#pages/workspace/ui/Workspace.svelte'
  import { assistantEntry, block, event, userEntry } from './events.js'
  import {
    account,
    agents,
    mainAgentId,
    now,
    profileOf,
    tools,
    models,
    providers,
  } from './workspace.js'
  import type { ReviewRun } from '@kodama/agents/protocol'

  let {
    initial = 'list',
    retrySave,
    onopencredentials = () => {},
  }: {
    onopencredentials?: () => void
    retrySave?: () => void
    initial?:
      | 'list'
      | 'detail'
      | 'running'
      | 'settings'
      | 'completed'
      | 'busy'
      | 'agents'
      | 'empty'
      | 'stress'
      | 'long'
      | 'unavailable'
      | 'disconnected'
  } = $props()
  const defaults = { provider: 'meta', modelId: 'muse-ember-1.1' }
  let settings = $state({ ...defaults })
  const catalog = $derived({
    tools: [],
    models:
      initial === 'disconnected'
        ? []
        : [
            ...(initial === 'unavailable' ? [] : [{ ...defaults, name: 'Ember 1.1' }]),
            { provider: 'openai', modelId: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
            { provider: 'deepseek', modelId: 'deepseek-v4.1-flash', name: 'V4.1 Flash' },
          ],
  })
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString()
  const examples: ReviewRun[] = [
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'hayatosc/kodama',
      number: 152,
      title: 'ワークスペース内の会話を検索',
      startedAt: ago(334),
      updatedAt: ago(180),
      result: {
        findings: [
          {
            id: 'search.ts-42',
            severity: 'high',
            path: 'search.ts',
            line: 42,
            state: 'open',
            message:
              '検索結果の先頭20件が表示されない\nページ番号は1から始まりますが、取得位置を page × limit で計算しています。1ページ目の取得位置が0になるようにしてください。',
          },
          {
            id: 'SearchPanel.svelte-86',
            severity: 'medium',
            path: 'SearchPanel.svelte',
            line: 86,
            state: 'open',
            message:
              '前の検索結果が新しい結果を上書きする\n検索語を変えたあと、先のリクエストが遅れて完了すると古い結果に戻ります。最後に送った検索の結果だけを反映してください。',
          },
          {
            id: 'indexer.ts-104',
            severity: 'medium',
            path: 'indexer.ts',
            line: 104,
            state: 'fixed',
            message: '削除した会話が検索結果に残る',
            evidence:
              '削除時に検索インデックスからも会話を除外しました。削除後に再検索するテストも追加しました。',
          },
          {
            id: 'search.test.ts-28',
            severity: 'low',
            path: 'search.test.ts',
            line: 28,
            state: 'fixed',
            message: '全角スペースだけの検索をテストしていない',
            evidence:
              '全角スペースのみの場合に検索が実行されないことを確認するテストを追加しました。',
          },
          {
            id: 'pagination.ts-17',
            severity: 'low',
            path: 'pagination.ts',
            line: 17,
            state: 'rejected',
            message: '結果が0件でも次のページを取得する',
            evidence:
              '呼び出し元で次のページが存在する場合だけ取得しています。0件のときは呼び出されません。',
          },
        ],
      },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'hayatosc/obelisk',
      number: 83,
      title: 'セッション履歴の読み込みを高速化',
      startedAt: ago(83),
      updatedAt: ago(0),
      result: { phase: 'trace' },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'hayatosc/kodama',
      number: 151,
      title: '切断後に会話を自動で再開',
      startedAt: ago(38),
      updatedAt: ago(0),
      result: { phase: 'initial' },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'team/mobile',
      number: 152,
      title: '通知の既読状態を端末間で同期',
      startedAt: ago(1208),
      updatedAt: ago(1080),
      result: {
        findings: [
          {
            id: 'notifications.test.ts-56',
            severity: 'low',
            path: 'notifications.test.ts',
            line: 56,
            state: 'open',
            message:
              '重複した通知のテストがない\n同じ通知を2回受け取っても未読数が増えないことを確認してください。',
          },
        ],
      },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'team/docs',
      number: 46,
      title: 'セットアップ手順に移行例を追加',
      startedAt: ago(106),
      updatedAt: ago(0),
      result: { phase: 'publish' },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'team/api',
      number: 321,
      title: '日付指定のエクスポートに対応',
      startedAt: ago(2630),
      updatedAt: ago(2520),
      result: {
        findings: [
          {
            id: 'export.ts-38',
            severity: 'medium',
            path: 'export.ts',
            line: 38,
            state: 'open',
            message:
              '終了日当日のデータが含まれない\n終了日の0時までを対象にしています。指定した日を含めるには翌日の0時より前のデータを取得してください。',
          },
          {
            id: 'README.md-48',
            severity: 'low',
            path: 'README.md',
            line: 48,
            state: 'fixed',
            message: '日付範囲の説明が古い',
            evidence: '開始日と終了日を含むことを明記しました。',
          },
        ],
      },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'hayatosc/obelisk',
      number: 82,
      title: '日付で履歴を絞り込む',
      startedAt: ago(3714),
      updatedAt: ago(3600),
      result: {
        findings: [
          {
            id: 'history.ts-57',
            severity: 'medium',
            path: 'history.ts',
            line: 57,
            state: 'fixed',
            message: '更新後も古い履歴が表示される',
            evidence: '更新時にキャッシュを破棄し、最新の履歴を取得するようにしました。',
          },
        ],
      },
    },
    {
      ...defaults,
      head: 'a'.repeat(40),
      repo: 'hayatosc/kodama',
      number: 149,
      title: 'キーボード操作の案内を更新',
      startedAt: ago(86448),
      updatedAt: ago(86400),
      result: { findings: [] },
    },
  ]
  const longRepo = 'northwind-industries-holdings/customer-notification-delivery-service'
  const longRun: ReviewRun = {
    ...defaults,
    head: 'a'.repeat(40),
    repo: longRepo,
    number: 12847,
    title:
      'refactor(notifications): NotificationDeliverySchedulerConfigurationProviderFactory を分割し、再送の上限をテナントごとに設定できるようにする',
    startedAt: ago(108_000),
    updatedAt: ago(93_600),
    result: {
      findings: [
        {
          id: 'long',
          severity: 'high',
          path: 'packages/customer-notification-delivery-service/src/providers/NotificationDeliverySchedulerConfigurationProviderFactory.test.ts',
          line: 10482,
          state: 'open',
          message:
            '`retryLimit` が無限大だと再送が止まらない\n`attempt < retryLimit` が常に真になります。',
          evidence: '```ts\nif (attempt < retryLimit) schedule()\n```',
        },
      ],
    },
  }
  const datasets = ['Demo data', 'Worst case', 'Empty', 'One', '1,000 rows']
  const stress = $derived(import.meta.env.DEV && initial === 'stress')
  let dataset = $derived(
    stress
      ? (datasets.find((value) => value === new URL(location.href).searchParams.get('data')) ??
          'Demo data')
      : 'Demo data',
  )
  function changeDataset(value: string) {
    if (value === dataset) return
    dataset = value
    selectedKey = undefined
    panel = undefined
    list = initialReviewList()
    const url = new URL(location.href)
    url.searchParams.set('data', value)
    history.replaceState(history.state, '', url)
  }
  function stressRuns(): ReviewRun[] {
    const repo = 'northwind-industries/customer-identity-and-access-management-platform'
    const run = { ...defaults, repo, head: 'b'.repeat(40), startedAt: ago(1725), updatedAt: ago(0) }
    const one: ReviewRun = {
      ...run,
      repo: 'x/y',
      number: 1,
      title: '修正',
      result: {
        findings: [
          {
            id: 'import',
            severity: 'low',
            path: 'a.ts',
            line: 1,
            state: 'open',
            message: 'Unused import.',
          },
        ],
      },
    }
    if (dataset === 'Empty') return []
    if (dataset === 'One') return [one]
    if (dataset === '1,000 rows')
      return Array.from({ length: 1000 }, (_, index) => ({
        ...one,
        repo: `platform/service-${index % 40}`,
        number: 1000 - index,
        title: `Release ${1000 - index}: update service dependencies`,
      }))
    return [
      {
        ...run,
        number: 124381,
        title:
          'fix: Prevent duplicate invitations in CustomerIdentityProviderSynchronizationConfiguration',
        modelId: 'openai/gpt-oss-120b-instruct-extended-context',
        result: {
          findings: Array.from({ length: 128 }, (_, i) => ({
            id: `invitation-${i}`,
            severity: i === 0 ? 'high' : 'medium',
            line: 12345 + i,
            state: 'open',
            path: 'src/features/organizations/members/CustomerIdentityProviderSynchronizationConfiguration.ts',
            message: `Invitation ${i + 1} loses its workspace scope.\nCheck https://example.com/workspaces/northwind/projects/release-candidate/permissions?tab=members&filter=unresolved before sending the invitation.`,
          })),
        },
      },
      {
        ...run,
        number: 124382,
        title: '\u{1F469}\u{1F3FD}\u200D\u{1F4BB} Đặng Thị Ngọc Hân の表示名と通知を同期',
        result: { phase: 'publish' },
      },
      one,
      { ...run, number: 124380, title: 'إصلاح تزامن الإشعارات بين الأجهزة', result: { failed: true } },
      {
        ...run,
        number: 124379,
        title: 'Escape <strong> &amp; **labels**',
        startedAt: ago(95040000),
        updatedAt: ago(95039000),
        result: { findings: [] },
      },
      ...examples,
    ]
  }
  const reviews = $derived(
    dataset !== 'Demo data'
      ? stressRuns()
      : initial === 'empty'
        ? []
        : initial === 'busy'
          ? Array.from({ length: 16 }, (_, index) =>
              examples.map((item) =>
                index === 0
                  ? item
                  : {
                      ...item,
                      repo: `team-${index}/${item.repo.split('/')[1]}`,
                      number: item.number + index,
                    },
              ),
            ).flat()
          : initial === 'long'
            ? [longRun, ...examples]
            : examples,
  )
  const summaries = $derived(
    reviews.map((run) => ({
      ...run,
      result: !('findings' in run.result)
        ? run.result
        : {
            total: run.result.findings.length,
            open: run.result.findings.filter((f) => f.state === 'open').length,
          },
    })),
  )
  let agentMode = $derived(initial === 'agents')
  let pane = $state<'list' | 'conversation'>('conversation')
  let selectedKey = $derived(
    initial === 'detail'
      ? 'hayatosc/kodama #152'
      : initial === 'running'
        ? 'hayatosc/obelisk #83'
        : initial === 'long'
          ? `${longRepo} #12847`
          : undefined,
  )
  let panel = $derived<App.PageState['reviewPanel']>(initial === 'settings' ? 'profile' : undefined)
  let list = $derived(initialReviewList(initial === 'completed' ? '完了' : undefined))
  let agentId = $state<string>(mainAgentId)
  const agent = $derived(agents.find((a) => a.agentId === agentId))
  const drafts = $state<Record<string, string>>({})
  const messages = $state<Record<string, string[]>>({})
  function send(text: string) {
    messages[agentId] = [...(messages[agentId] ?? []), text]
  }
  const conversation = $derived(
    applyEvent(
      emptyLive(),
      event.snapshot([
        ...(agentId === mainAgentId
          ? [
              userEntry(1, '今朝の調査、どこまで進んだ？'),
              assistantEntry(2, [
                block.text(
                  'research から論文3件の要約が届きました。発表用のメモにまとめています。',
                ),
              ]),
            ]
          : [assistantEntry(1, [block.text(agent?.latest ?? '')])]),
        ...(messages[agentId] ?? []).map((text, i) => userEntry(i + 3, text)),
      ]),
      now.getTime(),
    ),
  )
</script>

{#if agentMode && agent}
  <Workspace
    {agents}
    {mainAgentId}
    {account}
    {now}
    bind:pane
    bind:currentAgentId={agentId}
    onreviews={() => (agentMode = false)}
    profile={{ agent: profileOf(agent), providers, models, tasks: [], memories: [], activity: [] }}
    {tools}
    provider="anthropic"
    model="claude-sonnet-5-5"
  >
    {#snippet composer(mobile)}
      <Composer
        bind:value={() => drafts[agentId] ?? '', (text) => (drafts[agentId] = text)}
        agentName={agent.displayName}
        {mobile}
        onsend={send}
        onqueue={send}
        oncancel={() => {}}
      />
    {/snippet}
    <Transcript live={conversation} {agents} />
  </Workspace>
{:else}
  <div class="flex h-dvh flex-col">
    {#key dataset}
      <Reviews
        runs={summaries}
        getFindings={({ repo, number, startedAt, updatedAt }) => {
          const run = reviews.find(
            (r) =>
              r.repo === repo &&
              r.number === number &&
              r.startedAt === startedAt &&
              r.updatedAt === updatedAt,
          )
          return {
            current: run && 'findings' in run.result ? run.result.findings : null,
            refresh: () => Promise.resolve(),
          }
        }}
        {now}
        {catalog}
        {settings}
        {onopencredentials}
        saveFailure={
          retrySave ? { message: '設定を保存できませんでした。', retry: retrySave } : undefined
        }
        onsave={(next) => (settings = next)}
        onchat={() => {
          agentMode = true
          pane = 'list'
          panel = undefined
          selectedKey = undefined
        }}
        bind:list
        bind:selectedKey
        bind:panel
      />
    {/key}
    {#if stress}
      <div
        role="group"
        aria-label="Review data"
        class="mx-auto flex w-fit max-w-full shrink-0 flex-wrap justify-center rounded-full bg-muted p-1 text-xs"
      >
        {#each datasets as value (value)}
          <button
            type="button"
            class="min-h-11 rounded-full p-1 aria-pressed:bg-background"
            aria-pressed={value === dataset}
            onclick={() => changeDataset(value)}
          >
            {value}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}
