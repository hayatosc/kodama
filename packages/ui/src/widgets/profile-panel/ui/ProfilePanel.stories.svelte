<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test'
  import {
    activity,
    agents,
    integrations,
    memories,
    models,
    now,
    profileOf,
    providers,
    tasks,
    tools,
  } from '#testing/workspace.js'
  import ProfilePanel from './ProfilePanel.svelte'

  const [main] = agents
  const agent = main && profileOf(main)
  const dedicatedRow = agents.find((item) => item.kind === 'dedicated')
  const dedicatedAgent = dedicatedRow && profileOf(dedicatedRow)
  const renamed = fn(async () => true)
  const retryMemory = fn()
  const stopMemory = fn()
  const viewMemory = fn(() => stopMemory)
  const revise = fn(async () => true)
  let shown = $state.raw(agent)
  let memoryState = $state<'ready' | 'error'>('ready')
  let sheetOpen = $state(true)

  const { Story } = defineMeta({
    title: 'Kodama/ProfilePanel',
    component: ProfilePanel,
    tags: ['autodocs'],
    args: {
      agent,
      tasks,
      provider: 'anthropic',
      providers,
      model: 'claude-sonnet-5-5',
      models,
      activity,
      memories,
      tools,
      tab: 'details',
      now,
    },
    argTypes: {
      tab: { control: 'inline-radio', options: ['details', 'memory', 'tools'] },
    },
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'Agent details, memory search, capabilities and permissions. The header and tabs stay visible while the content scrolls. Details include upcoming reservations, current work, recent conversations and the provider and model controls.',
        },
      },
    },
  })
</script>

{#snippet template(args: Parameters<typeof ProfilePanel>[1])}
  <div class="flex h-dvh justify-end">
    <ProfilePanel {...args} tools={args.tools?.map((tool) => ({ ...tool }))} />
  </div>
{/snippet}

<Story name="Default" {template} />

<Story
  name="Memory unavailable"
  args={{ memories: [], memoryState: 'error', retryMemory, onmemoryopen: viewMemory }}
  beforeEach={() => {
    retryMemory.mockClear()
    stopMemory.mockClear()
    viewMemory.mockClear()
  }}
  {template}
  play={async ({ canvas }) => {
    await expect(viewMemory).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('tab', { name: '記憶' }))
    await expect(viewMemory).toHaveBeenCalledOnce()
    await expect(canvas.getByText('記憶を読み込めませんでした')).toBeVisible()
    await expect(canvas.queryByRole('searchbox')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(retryMemory).toHaveBeenCalledOnce()
    await userEvent.click(canvas.getByRole('tab', { name: '詳細' }))
    await expect(stopMemory).toHaveBeenCalledOnce()
    await expect(canvas.queryByText('記憶を読み込めませんでした')).toBeNull()
    await expect(canvas.getByText('アクティビティ')).toBeInTheDocument()
  }}
/>

<Story
  name="Short details without an extra scroll area"
  asChild
  play={async ({ canvas }) => {
    const panel = canvas.getByRole('complementary', { name: 'エージェントの詳細' })
    const fits = (element: HTMLElement) => {
      expect(element.scrollHeight).toBe(element.clientHeight)
      expect(element.scrollWidth).toBe(element.clientWidth)
    }
    const content = canvas.getByRole('tabpanel').parentElement
    if (!content) throw new Error('Missing tab container')
    await userEvent.click(canvas.getByRole('tab', { name: 'できること' }))
    await userEvent.click(canvas.getByRole('tab', { name: '詳細' }))
    fits(panel)
    fits(content)
    await expect(canvas.getByText('予約はありません')).toBeVisible()
  }}
>
  <div class="flex h-160 justify-end">
    {#if agent}
      <ProfilePanel {agent} {providers} {models} {memories} tasks={[]} activity={[]} />
    {/if}
  </div>
</Story>

<Story
  name="Switch tabs after scrolling"
  asChild
  play={async ({ canvas }) => {
    const panel = canvas.getByRole('complementary', { name: 'エージェントの詳細' })
    const tab = canvas.getByRole('tab', { name: '記憶' })
    const top = tab.getBoundingClientRect().top
    const content = canvas.getByRole('tabpanel').parentElement
    if (!content) throw new Error('Missing tab container')
    const work = canvas.getByRole('heading', { name: '現在の作業' })
    const bookings = canvas.getByRole('heading', { name: '予約' })
    await expect(work.getBoundingClientRect().top).toBeLessThan(
      bookings.getBoundingClientRect().top,
    )
    await userEvent.click(canvas.getByRole('button', { name: 'ほか1件の予約を表示' }))
    await userEvent.click(canvas.getByRole('button', { name: 'ほか1件を表示' }))
    await expect(canvas.getByText('週報を送信')).toBeVisible()
    content.scrollTop = content.scrollHeight
    expect(content.scrollTop).toBeGreaterThan(0)
    expect(panel.scrollHeight).toBe(panel.clientHeight)
    expect(tab.getBoundingClientRect().top).toBe(top)
    await userEvent.click(tab)
    await waitFor(() => expect(content.scrollTop).toBe(0))
    await expect(canvas.getByRole('searchbox', { name: '記憶を検索' })).toBeVisible()
  }}
>
  <div class="flex h-112 justify-end">
    {#if agent}
      <ProfilePanel {agent} {providers} {models} {tasks} {activity} {memories} {now} />
    {/if}
  </div>
</Story>

<Story
  name="Memory"
  args={{ tab: 'memory' }}
  {template}
  parameters={{
    docs: {
      description: {
        story: 'The 記憶 tab: typing in the search narrows the list by content or kind.',
      },
    },
  }}
/>

<Story
  name="Keep a correction when refreshing fails"
  beforeEach={() => {
    memoryState = 'ready'
  }}
  asChild
  play={async ({ canvas }) => {
    const [pencil] = canvas.getAllByRole('button', { name: 'この記憶を編集' })
    if (!pencil) throw new Error('Missing edit button')
    await userEvent.click(pencil)
    const field = await canvas.findByRole('textbox', { name: '記憶の内容' })
    await waitFor(() => expect(field).toHaveFocus())
    await userEvent.type(field, ' 書きかけ')
    memoryState = 'error'
    await expect(await canvas.findByText('記憶を読み込めませんでした')).toBeVisible()
    await userEvent.keyboard('の続き')
    await expect(canvas.getByRole('textbox', { name: '記憶の内容' })).toHaveValue(
      `${memories[0]?.content} 書きかけの続き`,
    )
  }}
>
  <div class="flex h-dvh justify-end">
    {#if agent}
      <ProfilePanel
        {agent}
        {providers}
        {models}
        {tools}
        tasks={[]}
        activity={[]}
        {memories}
        {memoryState}
        tab="memory"
        onrevise={revise}
      />
    {/if}
  </div>
</Story>

<Story
  name="Keep corrections when the sheet closes"
  beforeEach={() => {
    sheetOpen = true
    revise.mockClear()
  }}
  asChild
  play={async () => {
    const pencils = await screen.findAllByRole('button', { name: 'この記憶を編集' })
    const [first, second] = pencils
    if (!first || !second) throw new Error('Missing edit button')
    await userEvent.click(first)
    await userEvent.type(await screen.findByRole('textbox', { name: '記憶の内容' }), ' 一つ目')
    await userEvent.click(second)
    await waitFor(() =>
      expect(screen.getAllByRole('textbox', { name: '記憶の内容' })).toHaveLength(2),
    )
    sheetOpen = false
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    sheetOpen = true
    const fields = await screen.findAllByRole('textbox', { name: '記憶の内容' })
    await expect(fields).toHaveLength(2)
    await expect(fields[0]).toHaveValue(`${memories[0]?.content} 一つ目`)
    const [save] = screen.getAllByRole('button', { name: '保存' })
    if (!save) throw new Error('Missing save button')
    await userEvent.click(save)
    await waitFor(() =>
      expect(revise).toHaveBeenCalledWith({
        memoryId: memories[0]?.memoryId,
        content: `${memories[0]?.content} 一つ目`,
        expected: memories[0]?.content,
      }),
    )
    await waitFor(() =>
      expect(screen.getAllByRole('textbox', { name: '記憶の内容' })).toHaveLength(1),
    )
  }}
>
  {#if agent}
    <ProfilePanel
      {agent}
      {providers}
      {models}
      {tools}
      tasks={[]}
      activity={[]}
      {memories}
      tab="memory"
      presentation="sheet"
      onrevise={revise}
      bind:open={sheetOpen}
    />
  {/if}
</Story>

<Story
  name="Tools"
  args={{ tab: 'tools' }}
  {template}
  play={async ({ canvas }) => {
    const control = canvas.getByRole('switch', { name: 'ウェブ検索・閲覧' })
    await expect(control).toBeChecked()
    await userEvent.click(canvas.getByText('ウェブ検索・閲覧'))
    await expect(control).not.toBeChecked()
    await userEvent.click(canvas.getByText('ウェブ検索・閲覧'))
    await expect(control).toBeChecked()
  }}
  parameters={{
    docs: {
      description: {
        story: 'The できること tab preserves custom settings until the operator changes them.',
      },
    },
  }}
/>

<Story
  name="Dedicated agent"
  args={{
    agent: dedicatedAgent,
    operationsState: 'unsupported',
    tasks: [],
    activity: [],
    memories: [],
    tools: [],
  }}
  {template}
  play={async ({ canvas }) => {
    expect(canvas.queryByRole('tablist')).toBeNull()
    await expect(canvas.getByRole('button', { name: /^プロバイダー / })).toBeEnabled()
    await expect(canvas.getByRole('button', { name: /^モデル / })).toBeEnabled()
  }}
/>

<Story
  name="Editing the name"
  args={{ onrename: renamed }}
  {template}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Kodama の名前を変更' }))
  }}
/>

<Story
  name="Inline rename"
  tags={['!dev', '!autodocs']}
  args={{ onrename: renamed }}
  beforeEach={() => {
    renamed.mockClear()
  }}
  {template}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Kodama の名前を変更' }))
    const input = await canvas.findByRole('textbox', { name: 'エージェント名' })
    await expect(input).toHaveValue('Kodama')
    await expect(input).toHaveFocus()
    await expect(canvas.getByRole('button', { name: '名前を保存' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(canvas.queryByRole('textbox', { name: 'エージェント名' })).toBeNull(),
    )
    await expect(canvas.getByRole('button', { name: 'Kodama の名前を変更' })).toHaveFocus()
    expect(renamed).not.toHaveBeenCalled()

    await userEvent.click(canvas.getByRole('button', { name: 'Kodama の名前を変更' }))
    const edit = await canvas.findByRole('textbox', { name: 'エージェント名' })
    await userEvent.clear(edit)
    await userEvent.type(edit, 'ぴよ太')
    await userEvent.click(canvas.getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(renamed).toHaveBeenCalledWith('ぴよ太'))
  }}
/>

<Story
  name="Inline rename ends when the agent changes"
  tags={['!dev', '!autodocs']}
  beforeEach={() => {
    shown = agent
  }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Kodama の名前を変更' }))
    await userEvent.type(await canvas.findByRole('textbox', { name: 'エージェント名' }), ' draft')
    shown = dedicatedAgent
    await waitFor(() =>
      expect(canvas.queryByRole('textbox', { name: 'エージェント名' })).toBeNull(),
    )
  }}
>
  {#snippet template(args)}
    <ProfilePanel {...args} agent={shown ?? args.agent} onrename={renamed} />
  {/snippet}
</Story>

<Story
  name="Mobile sheet inline rename"
  tags={['!dev', '!autodocs']}
  args={{ presentation: 'sheet', open: true, onrename: renamed }}
  beforeEach={() => {
    renamed.mockClear()
  }}
  {template}
  play={async () => {
    const panel = within(await screen.findByRole('dialog', { name: 'Kodama の詳細' }))
    await userEvent.click(panel.getByRole('button', { name: 'Kodama の名前を変更' }))
    const edit = await panel.findByRole('textbox', { name: 'エージェント名' })
    await userEvent.clear(edit)
    await userEvent.type(edit, 'ぴよ太')
    await userEvent.click(panel.getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(renamed).toHaveBeenCalledWith('ぴよ太'))
  }}
/>

<Story
  name="Disabled"
  args={{ disabled: true }}
  {template}
  parameters={{
    docs: {
      description: {
        story:
          'While a change it made is being read back from the server, the model selects, policies, and switches wait; the tabs and the search still work.',
      },
    },
  }}
/>

<Story name="Tools disabled" args={{ tab: 'tools', disabled: true }} {template} />

<Story
  name="Assigned external tool"
  args={{
    tab: 'tools',
    tools: [...tools, ...integrations],
  }}
  {template}
  play={async ({ canvas }) => {
    const github = canvas.getByRole('combobox', { name: 'GitHubの書き込みの確認' })
    await expect(github).toHaveValue('auto')
    await userEvent.selectOptions(github, 'ask')
    await expect(github).toHaveValue('ask')
    const notion = canvas.getByRole('switch', { name: 'Notion' })
    await expect(notion).toBeChecked()
    await userEvent.click(canvas.getByText('Notion'))
    await expect(notion).not.toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'GitHub' })).toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'ウェブ検索・閲覧' })).toBeChecked()
  }}
/>
