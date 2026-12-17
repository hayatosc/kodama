<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { agentRows } from '#testing/settings.js'
  import { account, agents, mainAgentId, now } from '#testing/workspace.js'
  import Sidebar from './Sidebar.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/Sidebar',
    component: Sidebar,
    tags: ['autodocs'],
    args: { agents, mainAgentId, currentAgentId: mainAgentId, account, now },
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'The agent list in the left pane, 280px wide, built from the registry rows `AgentService.listAgents` returns. The registry has no main agent: the one the operator picks in the UI (`mainAgentId`) sits in the slot at the top with a 56px avatar, its state, and what it is doing now; without one, it is a plain row. The other working agents follow with a 36px avatar, the latest event, and at the right their unread notifications or how long ago it was; pinned agents come first, then running ones, then the most recent. Dedicated agents, such as the memory agent, sit under 「システム」 with gray avatars. Rows show the display name and choose the agent by its ID; the one on screen is marked as current. Search and create are at the top, the account at the bottom.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

  let current = $state<string>(mainAgentId)
  const onchanged = fn(async () => {})
</script>

<Story name="Default" asChild>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      onselect={(agentId) => (current = agentId)}
      {now}
    />
  </div>
</Story>

<Story
  name="Agent actions from the ellipsis"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The ellipsis opens the agent management menu; pressing it again closes the menu and keeps focus on the trigger.',
      },
    },
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const trigger = canvas.getByRole('button', { name: 'Kodama の操作' })
    await userEvent.click(trigger)
    const menu = await canvas.findByRole('menu', { name: 'Kodama の操作' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(menu.contains(document.activeElement)).toBe(true)
    await userEvent.click(trigger)
    await waitFor(() => expect(canvas.queryByRole('menu')).not.toBeInTheDocument())
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      summaries={agentRows}
      {onchanged}
      onselect={(agentId) => (current = agentId)}
      {now}
    />
  </div>
</Story>

<Story
  name="Without a main agent"
  asChild
  parameters={{
    docs: {
      description: {
        story: 'Until the operator picks one, every working agent is a plain row.',
      },
    },
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {account} {now} />
  </div>
</Story>
