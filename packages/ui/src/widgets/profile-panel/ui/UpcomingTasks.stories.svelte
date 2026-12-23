<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { tasks, now } from '#testing/workspace.js'
  import UpcomingTasks from './UpcomingTasks.svelte'
  const { Story } = defineMeta({
    title: 'Kodama/UpcomingTasks',
    component: UpcomingTasks,
    args: { tasks, now },
  })
</script>

<Story
  name="Upcoming"
  play={async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: /ほか.*予約を表示/ })
    await userEvent.click(button)
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(button)
    await expect(button).toHaveAttribute('aria-expanded', 'false')
  }}
/>
<Story
  name="Few runs left"
  args={{
    tasks: tasks
      .filter((task) => task.rule.kind !== 'once')
      .slice(0, 2)
      .map((task, index) => ({ ...task, executions: index ? 50 : 97, maxExecutions: 100 })),
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getAllByText(/回で終了/)).toHaveLength(1)
    await expect(canvas.getByText('あと3回で終了')).toBeVisible()
  }}
/>
<Story name="Empty" args={{ tasks: [] }} />
