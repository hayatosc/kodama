<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { formatToolDisplayName } from '#shared/lib/mcp.js'
  import ToolCall from './ToolCall.svelte'
  import ToolRun from './ToolRun.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/ToolRun',
    component: ToolRun,
    tags: ['autodocs'],
    parameters: {
      layout: 'padded',
      docs: {
        description: {
          component:
            'Tool executions that follow one another, folded into one row so the reply stays in view. While one runs, the row names it and counts its time; afterwards it says how many ran and of what kind. Opening it shows each ToolCall.',
        },
      },
    },
  })

  const searches = ['東京 天気 週末', '東京 イベント 週末', '上野 混雑']
</script>

{#snippet calls()}
  {#each searches as query (query)}
    <ToolCall
      name={formatToolDisplayName('web_search')}
      summary={query}
      state="done"
      durationMs={1800}
      fields={[{ name: '検索する言葉', value: query }]}
      result="1. 週末の天気 — example.com/weather"
    />
  {/each}
{/snippet}

<Story
  name="Finished"
  asChild
  play={async ({ canvas }) => {
    const row = canvas.getByText('東京 イベント 週末')
    await expect(row).not.toBeVisible()
    await userEvent.click(canvas.getByText('作業 3件'))
    await expect(row).toBeVisible()
  }}
>
  <ToolRun name="作業 3件" summary="ウェブ検索 3件" class="max-w-message">
    {@render calls()}
  </ToolRun>
</Story>

<Story name="Running" asChild>
  <ToolRun
    name={formatToolDisplayName('web_search')}
    summary="上野 混雑、ほか1件"
    running={{ durationMs: 2000 }}
    class="max-w-message"
  >
    {@render calls()}
  </ToolRun>
</Story>
