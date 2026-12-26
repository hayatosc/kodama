<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { integrations, tools } from '#testing/workspace.js'
  import AgentCapabilities from './AgentCapabilities.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/AgentCapabilities',
    component: AgentCapabilities,
    parameters: { layout: 'padded' },
    args: { tools: integrations },
  })
</script>

{#snippet template(args: Parameters<typeof AgentCapabilities>[1])}
  <div class="flex w-72 max-w-full flex-col gap-4">
    <AgentCapabilities {...args} tools={args.tools.map((tool) => ({ ...tool }))} />
  </div>
{/snippet}

<Story
  name="Integrations"
  {template}
  play={async ({ canvas }) => {
    const github = canvas.getByRole('combobox', { name: 'GitHubの書き込みの確認' })
    await expect(github).toHaveDisplayValue('重要な操作のみ')
    const label = canvas.getByText('書き込みの確認').getBoundingClientRect()
    const control = github.getBoundingClientRect()
    expect(label.right).toBeLessThanOrEqual(control.left)
    expect(label.top).toBeLessThan(control.bottom)
    expect(label.bottom).toBeGreaterThan(control.top)
    await userEvent.selectOptions(github, 'ask')
    await expect(github).toHaveDisplayValue('毎回')
    await userEvent.selectOptions(github, 'auto')
    expect(canvas.queryByRole('combobox', { name: /Notion/ })).toBeNull()
  }}
/>
<Story
  name="Multiple integrations"
  args={{
    tools: [
      ...tools,
      ...integrations,
      {
        name: 'mcp-server:shared',
        description: '開発チームの共有ワークスペース',
        writeConfirmation: 'mixed',
        enabled: true,
        policy: 'allow',
        external: true,
      },
    ],
  }}
  {template}
  play={async ({ canvas }) => {
    const github = canvas.getByRole('combobox', { name: 'GitHubの書き込みの確認' })
    const shared = canvas.getByRole('combobox', {
      name: '開発チームの共有ワークスペースの書き込みの確認',
    })
    const main = canvas.getByRole('combobox', { name: '実行時の確認' })
    await expect(shared).toHaveValue('')
    await expect(main).toHaveValue('')
    await userEvent.selectOptions(shared, 'ask')
    await userEvent.selectOptions(main, 'standard')
    await expect(main).toHaveValue('standard')
    await expect(shared).toHaveValue('ask')
    await expect(github).toHaveValue('auto')
    await userEvent.click(canvas.getByText('GitHub'))
    expect(canvas.queryByRole('combobox', { name: 'GitHubの書き込みの確認' })).toBeNull()
    await expect(shared).toHaveValue('ask')
    await userEvent.click(canvas.getByText('GitHub'))
    await expect(canvas.getByRole('combobox', { name: 'GitHubの書き込みの確認' })).toHaveValue(
      'auto',
    )
  }}
/>
