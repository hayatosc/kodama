<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'

  const noop = () => {}

  const { Story } = defineMeta({
    title: 'Screens/WorkspaceEmptyStates',
    component: WorkspaceEmptyStates,
    tags: ['autodocs'],
    args: {
      mode: 'onboarding',
      onretryregistry: noop,
      onretryseed: noop,
      oncreatefirst: noop,
      onopencredentials: noop,
      onopenmain: noop,
    },
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'Full-screen states shown before or instead of a conversation: initial loading skeleton, registry connection failure, first-agent onboarding across provider readiness states, and unknown `/agents/[id]` routes.',
        },
      },
    },
  })
</script>

<Story
  name="Connection error"
  args={{ mode: 'connection-error', onretryregistry: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('エージェントに接続できません')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    await expect(args.onretryregistry).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Onboarding checking"
  args={{ mode: 'onboarding' }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('エージェントはまだいません')).toBeVisible()
    await expect(canvas.getByText('作成に必要な認証情報を確認しています。')).toBeVisible()
    await expect(canvas.queryByRole('button')).toBeNull()
  }}
/>

<Story
  name="Onboarding needs any provider"
  args={{ mode: 'onboarding', missingProviders: ['any'], onopencredentials: fn() }}
  play={async ({ canvas, args }) => {
    await expect(
      canvas.getByText('プロバイダーを接続すると、最初のエージェントを作成できます。'),
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '認証情報を登録' }))
    await expect(args.onopencredentials).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Onboarding needs named providers"
  args={{
    mode: 'onboarding',
    missingProviders: ['Anthropic', 'OpenAI'],
    onopencredentials: fn(),
  }}
  play={async ({ canvas, args }) => {
    await expect(
      canvas.getByText(
        'Anthropic、OpenAI の認証情報を登録すると、最初のエージェントを作成できます。',
      ),
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '認証情報を登録' }))
    await expect(args.onopencredentials).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Onboarding ready"
  args={{ mode: 'onboarding', missingProviders: [], oncreatefirst: fn() }}
  play={async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: '最初のエージェントを作成' }))
    await expect(args.oncreatefirst).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Onboarding seed error"
  args={{ mode: 'onboarding', seedError: true, onretryseed: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('作成に必要な認証情報を確認できませんでした。')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    await expect(args.onretryseed).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Agent not found"
  args={{ mode: 'agent-not-found', onopenmain: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('エージェントが見つかりません')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'メインエージェントへ戻る' }))
    await expect(args.onopenmain).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Deleted main"
  args={{ mode: 'agent-not-found', mainMissing: true, onopenmain: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('エージェントが見つかりません')).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: '設定でメインエージェントを選ぶ' }),
    ).toBeVisible()
    await expect(canvas.queryByRole('textbox')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '設定でメインエージェントを選ぶ' }))
    await expect(args.onopenmain).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Loading"
  args={{ mode: 'loading' }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('読み込んでいます')
  }}
/>
