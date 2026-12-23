<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor } from 'storybook/test'
  import { tasks, now } from '#testing/workspace.js'
  import UpcomingTasks from './UpcomingTasks.svelte'
  const manage = fn(async () => {})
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
<Story
  name="Manage reservations"
  args={{ onmanage: manage, expanded: true }}
  play={async ({ canvas }) => {
    manage.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '朝のまとめを作って送るを停止' }))
    await expect(manage).toHaveBeenLastCalledWith('task-morning', 'pause')
    await userEvent.click(canvas.getByRole('button', { name: '週報をまとめるを再開' }))
    await expect(manage).toHaveBeenLastCalledWith('task-weekly', 'resume')
    await expect(canvas.queryByRole('button', { name: /追加調査.*停止/ })).toBeNull()
    const cancel = canvas.getByRole('button', { name: '朝のまとめを作って送るを取り消す' })
    await userEvent.click(cancel)
    await userEvent.click(await screen.findByRole('button', { name: 'キャンセル' }))
    await expect(manage).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await userEvent.click(cancel)
    await userEvent.click(await screen.findByRole('button', { name: '予約を取り消す' }))
    await waitFor(() => expect(manage).toHaveBeenLastCalledWith('task-morning', 'cancel'))
  }}
/>
<Story name="Empty" args={{ tasks: [] }} />
