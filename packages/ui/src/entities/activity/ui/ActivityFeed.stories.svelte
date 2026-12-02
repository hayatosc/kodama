<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import ActivityFeed from './ActivityFeed.svelte'
  import type { ActivityItem } from '../model/activity.js'

  /** The mock "now" every story writes its times against. */
  const now = new Date(2026, 10, 25, 9, 30)
  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 10, day, hour, minute).toISOString()

  const items: ActivityItem[] = [
    { id: 'run', at: at(25, 9, 0), source: 'run', summary: '朝のまとめを作成中', active: true },
    {
      id: 'n5',
      at: at(25, 8, 12),
      source: 'contact',
      outcome: 'succeeded',
      summary: 'research から返信: 論文3件の要約',
      unread: true,
    },
    {
      id: 'n4',
      at: at(25, 3, 0),
      source: 'schedule',
      outcome: 'succeeded',
      summary: '朝のまとめを送りました',
    },
    {
      id: 'n3',
      at: at(25, 2, 40),
      source: 'approval',
      outcome: 'failed',
      summary: 'execute_code の承認が期限切れ',
    },
    { id: 'n2', at: at(24, 18, 5), source: 'outbox', outcome: 'succeeded', summary: '週報を送信' },
    {
      id: 'n1',
      at: at(23, 22, 0),
      source: 'mcp',
      outcome: 'cancelled',
      summary: 'GitHub の登録を取り消し',
    },
  ]

  const { Story } = defineMeta({
    title: 'Kodama/ActivityFeed',
    component: ActivityFeed,
    tags: ['autodocs'],
    args: { items, now, compact: false },
    argTypes: { compact: { control: 'boolean' } },
    parameters: {
      docs: {
        description: {
          component:
            'What an agent did while nobody was watching, newest first: its notifications (`AgentService.notifications`) from requests to other agents, scheduled runs, tool approvals, the outbox, and MCP, plus the run in progress. Each row is a right-aligned time (09:00 today, 昨日, then 10/28), a node on a thin line (the source’s 16px icon, or a dot), and the summary, bold until it is read, then how it ended unless it succeeded. Work in progress has the running dot; a failure has the destructive dot and summary. The compact form, with a 44px time column, goes in the right pane. Source: `design/components/ActivityFeed`.',
        },
      },
    },
  })
</script>

<Story name="Default" />

<Story
  name="Compact"
  args={{ compact: true, items: items.slice(0, 5) }}
  parameters={{
    docs: { description: { story: 'The right pane’s narrower form, as in the profile panel.' } },
  }}
/>
