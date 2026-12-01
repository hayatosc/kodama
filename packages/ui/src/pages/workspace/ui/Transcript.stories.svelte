<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import {
    assistantEntry,
    block,
    event,
    peerEntry,
    scheduledEntry,
    toolResultEntry,
    userEntry,
  } from '#testing/events.js'
  import { agents, ids, pendingApproval } from '#testing/workspace.js'
  import { applyEvent, emptyLive } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'

  /** research's conversation: a request from Kodama, a reservation's run, and a reply in progress. */
  const live = [
    event.snapshot([
      peerEntry(1, ids.kodama, 1, 'Durable Objects のアラームの論文を探して'),
      assistantEntry(2, [
        block.thinking('論文データベースを当たる'),
        block.toolCall('t1', 'web_search', { query: 'durable objects alarm retry', limit: 5 }),
      ]),
      toolResultEntry(3, 't1', 'web_search', '5 件\n1. Alarms · Cloudflare docs', {
        durationMs: 2600,
      }),
      assistantEntry(4, [block.text('関連する論文を3件見つけました。\n\n要約を添えて返します。')]),
      scheduledEntry(5, 'task-morning', new Date(2026, 10, 25, 9, 0).getTime()),
      userEntry(6, '出典の URL も添えて'),
    ]),
    event.runStart(7),
    event.messageEnd(
      assistantEntry(8, [block.toolCall('t2', 'web_fetch', { url: 'https://example.org/paper' })]),
    ),
    event.toolStart('t2', 'web_fetch', { url: 'https://example.org/paper' }),
    event.messageStart(),
    event.thinking('出典のページを開いている'),
  ].reduce((state, item, index) => applyEvent(state, item, index), emptyLive())

  const { Story } = defineMeta({
    title: 'Screens/Transcript',
    component: Transcript,
    tags: ['autodocs'],
    args: { live, agents },
    parameters: {
      docs: {
        description: {
          component:
            'One agent’s conversation drawn from its `subscribe` events: the operator’s messages (`kodama.operator-message`), other agents’ requests with their sender and hop (`kodama.agent-message`), the runs a reservation started (`kodama.scheduled-message`), thoughts, tool calls from `tool_execution_start` to their result, and replies; then calls waiting for approval (`deferredCalls`) and the reply being written. Replies show their paragraphs as text until Streamdown renders their Markdown.',
        },
      },
    },
  })
</script>

<Story name="Default" />

<Story
  name="Waiting for approval"
  args={{ approvals: [pendingApproval] }}
  parameters={{
    docs: {
      description: { story: 'A call deferred for approval waits at the end with 承認 and 拒否.' },
    },
  }}
/>
