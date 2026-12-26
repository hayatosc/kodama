<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'

  const noop = () => {}

  const { Story } = defineMeta({
    title: 'Screens/WorkspaceStatusCallouts',
    component: WorkspaceStatusCallouts,
    tags: ['autodocs'],
    args: {
      disconnected: false,
      settingsError: false,
      approvalsError: undefined,
      reportsError: undefined,
      onreloadreports: noop,
      onreloadsettings: noop,
      onreloadapprovals: noop,
    },
    parameters: {
      layout: 'padded',
      docs: {
        description: {
          component:
            'Inline status banners for a disconnected stream and failed settings, report or approval queries.',
        },
      },
    },
  })
</script>

<Story
  name="Disconnected"
  args={{ disconnected: true }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('会話の更新が途切れています')).toBeVisible()
    await expect(canvas.getByText('再接続を待っています。')).toBeVisible()
  }}
/>

<Story
  name="Settings error"
  args={{ settingsError: true, onreloadsettings: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('設定を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreloadsettings).toHaveBeenCalledOnce()
    await expect(args.onreloadsettings).toHaveBeenCalledWith()
  }}
/>

<Story
  name="Memory reports error"
  args={{ reportsError: new Error('Failed to fetch'), onreloadreports: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('記憶の整理結果を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreloadreports).toHaveBeenCalledOnce()
    await expect(args.onreloadreports).toHaveBeenCalledWith()
  }}
/>

<Story
  name="Approvals error"
  args={{ approvalsError: new Error('503 Service Unavailable'), onreloadapprovals: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('承認待ちの操作を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreloadapprovals).toHaveBeenCalledOnce()
    await expect(args.onreloadapprovals).toHaveBeenCalledWith()
  }}
/>

<Story
  name="All callouts"
  args={{
    disconnected: true,
    settingsError: true,
    approvalsError: new Error('timed out'),
    onreloadsettings: fn(),
    onreloadapprovals: fn(),
  }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('会話の更新が途切れています')).toBeVisible()
    await expect(canvas.getByText('設定を読み込めませんでした')).toBeVisible()
    await expect(canvas.getByText('承認待ちの操作を読み込めませんでした')).toBeVisible()
    const buttons = canvas.getAllByRole('button', { name: '再読み込み' })
    await expect(buttons).toHaveLength(2)
    await userEvent.click(buttons[0]!)
    await userEvent.click(buttons[1]!)
    await expect(args.onreloadsettings).toHaveBeenCalledOnce()
    await expect(args.onreloadsettings).toHaveBeenCalledWith()
    await expect(args.onreloadapprovals).toHaveBeenCalledOnce()
    await expect(args.onreloadapprovals).toHaveBeenCalledWith()
  }}
/>
