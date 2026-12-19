<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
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
            'An agent’s profile in the right pane, 320px wide: a 72px avatar with its name and status badge, then three tabs. **詳細** holds its reservations (`scheduledTasks`: the active and paused ones, with their rule in words) and next run, its provider and model (`AgentConfig.model`, searchable selects without an outline), and a compact activity feed of its notifications. **記憶** holds a search and its own memories (`memories`), each with its kind (事実, 指示, 出来事, タスク), how it was written, and its date; they are read-only, since no RPC edits them. **できること** groups capabilities and confirmation settings, separately from external connections.',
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
