<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
  import {
    activity,
    agents,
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
  let shown = $state.raw(agent)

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
            'An agent’s profile in the right pane, 320px wide: a 72px avatar with its name (and optional inline rename) and status badge, then three tabs. **詳細** holds its reservations (`scheduledTasks`: the active and paused ones, with their rule in words) and next run, its provider and model (`AgentConfig.model`, searchable selects without an outline — enabled for dedicated agents too), and a compact activity feed of its notifications. **記憶** holds a search and its own memories (`memories`), each with its kind (事実, 指示, 出来事, タスク), how it was written, and its date; they are read-only, since no RPC edits them. **できること** groups capabilities and confirmation settings, separately from external connections.',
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
  name="Tools"
  args={{ tab: 'tools' }}
  {template}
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
    await expect(
      canvas.getByText('このエージェントの予約・アクティビティ・記憶は表示できません。'),
    ).toBeVisible()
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
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(canvas.queryByRole('textbox', { name: 'エージェント名' })).toBeNull(),
    )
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
  args={{ sheet: true, onrename: renamed }}
  beforeEach={() => {
    renamed.mockClear()
  }}
  {template}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Kodama の名前を変更' }))
    const edit = await canvas.findByRole('textbox', { name: 'エージェント名' })
    await userEvent.clear(edit)
    await userEvent.type(edit, 'ぴよ太')
    await userEvent.click(canvas.getByRole('button', { name: '名前を保存' }))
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
    tools: [
      ...tools,
      {
        name: 'mcp-server:github',
        description: 'GitHub',
        writeConfirmation: 'auto',
        enabled: true,
        policy: 'allow',
        external: true,
      },
      {
        name: 'mcp-server:notion',
        description: 'Notion',
        enabled: true,
        policy: 'allow',
        external: true,
      },
    ],
  }}
  {template}
  play={async ({ canvas }) => {
    const notion = canvas.getByRole('switch', { name: 'Notion' })
    await expect(notion).toBeChecked()
    await userEvent.click(notion)
    await expect(notion).not.toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'GitHub' })).toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'ウェブ検索・閲覧' })).toBeChecked()
  }}
/>
