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
      onreload: noop,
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
  args={{ settingsError: true, onreload: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('設定を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreload).toHaveBeenCalledOnce()
    await expect(args.onreload).toHaveBeenCalledWith()
  }}
/>

<Story
  name="Memory reports error"
  args={{ reportsError: new Error('Failed to fetch'), onreload: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('記憶の整理結果を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreload).toHaveBeenCalledOnce()
    await expect(args.onreload).toHaveBeenCalledWith()
  }}
/>

<Story
  name="Approvals error"
  args={{ approvalsError: new Error('503 Service Unavailable'), onreload: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('承認待ちの操作を読み込めませんでした')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreload).toHaveBeenCalledOnce()
    await expect(args.onreload).toHaveBeenCalledWith()
  }}
/>

<Story
  name="Several failures"
  args={{
    disconnected: true,
    settingsError: true,
    approvalsError: new Error('timed out'),
    onreload: fn(),
  }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('会話の更新が途切れています')).toBeVisible()
    await expect(canvas.getByText('一部の情報を読み込めませんでした')).toBeVisible()
    await expect(canvas.queryByText('設定を読み込めませんでした')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    await expect(args.onreload).toHaveBeenCalledOnce()
  }}
/>
