<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { Message, ToolCall, type PeerSender } from '#entities/message/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import Workspace from './Workspace.svelte'
  import type { ActivityItem } from '#entities/activity/index.js'
  import type { ComboboxOption } from '#shared/ui/combobox/index.js'
  import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import type { AgentTool, MemoryItem } from '#widgets/profile-panel/index.js'

  /** The mock "now" the list and the activity are written against. */
  const now = new Date(2026, 10, 25, 9, 30)
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
  const at = (month: number, day: number, hour: number, minute: number) =>
    new Date(2026, month - 1, day, hour, minute).toISOString()

  const main: SidebarAgent = {
    agentId: '00000000-0000-4000-8000-000000000001',
    slug: 'assistant',
    kind: 'working',
    status: 'running',
    avatar: { color: 'ink', pose: 'work' },
    latest: 'research と調査中',
    latestAt: ago(1),
    unread: 0,
  }

  const agents: SidebarAgent[] = [
    {
      agentId: '7f3a9c21-4d1e-4b8a-9c3f-2e6d8a1b5c07',
      slug: 'research',
      kind: 'working',
      status: 'live',
      avatar: { color: 'violet', pose: 'live' },
      latest: '論文3件の要約を返しました',
      latestAt: ago(8),
      unread: 2,
    },
    {
      agentId: 'a1',
      slug: 'scheduler',
      kind: 'working',
      status: 'queued',
      avatar: { color: 'teal', pose: 'sleep' },
      latest: '次は 03:00 に起きます',
      latestAt: ago(25),
      unread: 0,
    },
    {
      agentId: 'a2',
      slug: 'mailer',
      kind: 'working',
      status: 'error',
      avatar: { color: 'red', pose: 'worried' },
      latest: '認証情報が見つかりません',
      latestAt: ago(65),
      unread: 0,
    },
    {
      agentId: 'a3',
      slug: 'clipper',
      kind: 'working',
      status: 'live',
      avatar: { color: 'orange', pose: 'idle' },
      latest: '記事を5件保存しました',
      latestAt: new Date(2026, 10, 24, 20, 0).toISOString(),
      unread: 0,
    },
    {
      agentId: 'a4',
      slug: 'writer',
      kind: 'working',
      status: 'paused',
      avatar: { color: 'pink', pose: 'paused' },
      latest: '一時停止中',
      latestAt: new Date(2026, 10, 22, 12, 0).toISOString(),
      unread: 0,
    },
  ]

  const system: SidebarAgent[] = [
    {
      agentId: 's1',
      slug: 'system:memory',
      kind: 'dedicated',
      status: 'running',
      avatar: { color: 'system', pose: 'work' },
      latest: '記憶の抽出キューを処理中',
      latestAt: ago(3),
      unread: 12,
    },
  ]

  const providers: ComboboxOption[] = ['Anthropic', 'OpenAI', 'Google', 'OpenRouter'].map(
    (value) => ({ value }),
  )
  const models: ComboboxOption[] = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map(
    (value) => ({ value }),
  )
  const activity: ActivityItem[] = [
    { id: '1', at: at(11, 25, 9, 0), kind: 'cron', subject: 'まとめを作成中', active: true },
    { id: '2', at: at(11, 25, 8, 12), kind: 'peer', subject: 'research', detail: 'から返信' },
    { id: '3', at: at(11, 25, 3, 0), kind: 'alarm', subject: 'アラームで再開' },
    { id: '4', at: at(11, 25, 2, 41), kind: 'memory', subject: '記憶を抽出', detail: '· 2件' },
    { id: '5', at: at(11, 25, 2, 40), kind: 'error', subject: 'web_fetch 失敗' },
  ]
  const memories: MemoryItem[] = [
    {
      id: 'm1',
      kind: 'fact',
      text: '発表は 11/7（木）、持ち時間は 20 分。',
      source: 'research',
      at: at(10, 30, 12, 0),
    },
    {
      id: 'm2',
      kind: 'preference',
      text: '要約は 3 行以内、出典の URL を必ず付ける。',
      source: 'あなた',
      at: at(10, 28, 12, 0),
    },
  ]
  const tools: AgentTool[] = [
    { name: 'web_search', description: 'Web を検索する', enabled: true },
    { name: 'web_fetch', description: 'ページや PDF を読む', enabled: true },
    { name: 'contact_agent', description: '他のエージェントに依頼する', enabled: true },
    {
      name: 'history_search',
      description: '過去の会話を探す（システムが管理）',
      enabled: true,
      locked: true,
    },
  ]

  const research: PeerSender = {
    slug: 'research',
    agentId: '7f3a9c21-4d1e-4b8a-9c3f-2e6d8a1b5c07',
    hop: 1,
    color: 'violet',
    pose: 'live',
  }

  /** The details' mock data; the agent itself follows the row chosen in the list. */
  const details = {
    routines: [{ id: 'morning', name: '毎朝のまとめ', schedule: '09:00 毎日' }],
    nextAlarm: '03:00',
    providers,
    models,
    activity,
    memories,
  } as const

  /** Storybook viewports at the three widths the screen is drawn for. */
  const viewports = {
    desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
    tablet: { name: 'Tablet', styles: { width: '1100px', height: '820px' }, type: 'tablet' },
    phone: { name: 'Phone', styles: { width: '375px', height: '760px' }, type: 'mobile' },
  } as const

  const { Story } = defineMeta({
    title: 'Screens/Workspace',
    component: Workspace,
    parameters: {
      layout: 'fullscreen',
      viewport: { options: viewports },
      docs: {
        description: {
          component:
            'The whole screen, one layout that changes with the width. From 1280px it is three panes: the agent list (280px), the conversation with the Composer at the bottom, and the agent’s details (320px). From 1024px the details fold into a drawer opened by the info button at the top end of the conversation. Below 1024px one pane shows at a time: the list under a 「Kodama」 heading, or the conversation under an app bar with a back button; the details open as a sheet from the bottom. Sources: `design/components/Workspace`, `design/components/Mobile`.',
        },
      },
    },
  })
</script>

<script lang="ts">
  let currentSlug = $state('assistant')
  let provider = $state('Anthropic')
  let model = $state('claude-sonnet-5-5')
  let agentTools = $state(tools.map((tool) => ({ ...tool })))
  let draft = $state('')
  let queue = $state(['出典のURLも添えて', '最後に3行で要約して'])
  const noop = () => {}

  const chosen = $derived(
    [main, ...agents, ...system].find((agent) => agent.slug === currentSlug) ?? main,
  )
  const profile = $derived({
    ...details,
    agent: { slug: chosen.slug, status: chosen.status, avatar: chosen.avatar },
  })
</script>

{#snippet conversation()}
  <div class="flex flex-col gap-3">
    <Message role="user">Durable Objects のアラーム、来週の発表用にまとめておいて</Message>
    <div class="flex max-w-message flex-col items-start gap-2">
      <Message role="thinking">research に論文側を頼んでくる。</Message>
      <ToolCall
        class="w-full"
        name="contact_agent"
        summary="research · 返信あり"
        state="done"
        durationMs={38_000}
        args={{ target: 'research', message: '論文側の調査をお願い' }}
        result="関連する論文を3件見つけました。要約を添えて返します。"
      />
      <Message role="peer" from={research}>
        <p>関連する論文を3件見つけました。要約を添えて返します。</p>
      </Message>
    </div>
    <Message role="assistant" class="mt-4">
      <p>ここまでの材料でざっくり骨組みを作りました。</p>
      <p><strong>アラームの基本</strong></p>
      <ul>
        <li>
          <strong>1オブジェクト1アラーム</strong>：<code>setAlarm()</code> で次の時刻を上書きする。
        </li>
        <li><strong>少なくとも1回</strong>：失敗すると指数バックオフで再実行される。</li>
        <li><strong>復旧に使う</strong>：Kodama は中断した run をアラームで拾い直している。</li>
      </ul>
      <p>明日の朝 9 時に、公式の変更履歴と突き合わせた版を出します。</p>
    </Message>
    <Message role="thinking" typing class="mt-4">公式の変更履歴と突き合わせ中</Message>
  </div>
{/snippet}

{#snippet composer(mobile: boolean)}
  <Composer
    bind:value={draft}
    agentName="assistant"
    running
    {queue}
    {mobile}
    onsend={noop}
    onqueue={(text) => queue.push(text)}
    onremove={(index) => queue.splice(index, 1)}
    oncancel={noop}
  />
{/snippet}

{#snippet screen(args: { pane?: 'list' | 'conversation'; detailsOpen?: boolean })}
  <Workspace
    {main}
    {agents}
    {system}
    account={{ name: 'hayatosc' }}
    bind:currentSlug
    {profile}
    bind:provider
    bind:model
    bind:tools={agentTools}
    pane={args.pane}
    detailsOpen={args.detailsOpen}
    {composer}
    {now}
  >
    {@render conversation()}
  </Workspace>
{/snippet}

<Story name="Default" asChild>
  {@render screen({})}
</Story>

<Story
  name="Desktop"
  asChild
  globals={{ viewport: { value: 'desktop', isRotated: false } }}
  parameters={{
    docs: { description: { story: 'From 1280px: the list, the conversation, and the details.' } },
  }}
>
  {@render screen({})}
</Story>

<Story
  name="Tablet"
  asChild
  globals={{ viewport: { value: 'tablet', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story: 'From 1024px to 1279px: the details fold into a drawer opened by the info button.',
      },
    },
  }}
>
  {@render screen({})}
</Story>

<Story
  name="Phone list"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: { description: { story: 'Below 1024px: the agent list as a screen of its own.' } },
  }}
>
  {@render screen({ pane: 'list' })}
</Story>

<Story
  name="Phone conversation"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story:
          'The conversation under an app bar; typing while the agent runs offers 「キューに追加」 in place of Tab.',
      },
    },
  }}
>
  {@render screen({ pane: 'conversation' })}
</Story>

<Story
  name="Phone details"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story: 'The details as a sheet from the bottom; the scrim, ×, and Esc close it.',
      },
    },
  }}
>
  {@render screen({ pane: 'conversation', detailsOpen: true })}
</Story>
