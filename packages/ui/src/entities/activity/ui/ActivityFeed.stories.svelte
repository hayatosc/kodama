<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import ActivityFeed from './ActivityFeed.svelte'
  import type { ActivityItem } from '../model/activity.js'

  const now = new Date(2026, 10, 25, 9, 30)
  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 10, day, hour, minute).toISOString()

  const items: ActivityItem[] = [
    {
      id: 'run',
      at: at(25, 9, 0),
      source: 'run',
      summary: '朝のまとめ',
      detail: '会議のメモから決定事項を整理中',
      status: 'in_progress',
    },
    {
      id: 'n5',
      at: at(25, 8, 12),
      source: 'contact',
      outcome: 'succeeded',
      summary: '調査係から返信が届きました',
      detail: '関連する論文3件の要約',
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
      source: 'run',
      outcome: 'failed',
      summary: '集計スクリプトの実行',
      detail: '承認の期限が切れました',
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
            'Current work and pending decisions come first. Recent requests, replies, and scheduled work are grouped by local date. Select a linked item to return to the conversation.',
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
