<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { expect } from 'storybook/test'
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
            'An agent’s profile in the right pane, 320px wide: a 72px avatar with its name and status badge, then three tabs. **詳細** holds its reservations (`scheduledTasks`: the active and paused ones, with their rule in words) and next run, its provider and model (`AgentConfig.model`, searchable selects without an outline), and a compact activity feed of its notifications. **記憶** holds a search and its own memories (`memories`), each with its kind (事実, 指示, 出来事, タスク), how it was written, and its date; they are read-only, since no RPC edits them. **ツール** lists each tool with its policy (許可, 自動, 確認, 拒否 from `toolPolicy`) and a switch for whether it is in `tools`; the memory extension’s tools are always on, so only their policy changes.',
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
        story:
          'The ツール tab: a disabled tool keeps its policy for when it is turned back on; memory_search and remember come from the memory extension, so their switches stay on.',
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
        name: 'mcp_calendar_write',
        description: 'calendar / write',
        enabled: true,
        policy: 'ask',
        external: true,
        locked: true,
      },
    ],
  }}
  {template}
  play={async ({ canvas }) => {
    const toggle = canvas.getByRole('switch', { name: 'mcp_calendar_write' })
    const policy = canvas.getByRole('combobox', { name: 'mcp_calendar_write の方針' })
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeDisabled()
    await expect(policy).toHaveValue('ask')
    await expect(policy).toBeDisabled()
  }}
/>
