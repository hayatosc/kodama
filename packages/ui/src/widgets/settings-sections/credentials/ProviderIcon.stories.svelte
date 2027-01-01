<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect } from 'storybook/test'
  import McpServerIcon from '../../../entities/mcp/ui/McpServerIcon.svelte'
  import ProviderIcon from './ProviderIcon.svelte'

  const providers = [
    'anthropic',
    'openai',
    'openai-codex',
    'google',
    'google-gemini-cli',
    'github-copilot',
    'unknown-provider',
  ] as const

  const mcpServers = [
    { name: 'GitHub', endpoint: 'https://api.githubcopilot.com/mcp/' },
    { name: 'Linear', endpoint: 'https://mcp.linear.app/mcp' },
    { name: 'Notion', endpoint: 'https://mcp.notion.com/mcp' },
    { name: 'Slack', endpoint: 'https://mcp.slack.com/mcp' },
    { name: 'Custom Docs', endpoint: 'https://docs.example.com/mcp' },
  ] as const

  const { Story } = defineMeta({
    title: 'Kodama/Provider icons',
    component: ProviderIcon,
    tags: ['autodocs'],
    args: { provider: 'anthropic', size: 'md' },
    parameters: {
      layout: 'padded',
      docs: {
        description: {
          component:
            'Brand icons for model providers and deterministic monogram/raster badges for MCP servers.',
        },
      },
    },
  })
</script>

<Story name="Default" />

<Story
  name="Provider gallery"
  asChild
  play={async ({ canvas }) => {
    for (const provider of providers) {
      await expect(canvas.getByText(provider)).toBeVisible()
    }
  }}
>
  <ul class="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4">
    {#each providers as provider (provider)}
      <li class="flex items-center gap-3 rounded-xl border p-3">
        <ProviderIcon {provider} size="md" />
        <ProviderIcon {provider} size="sm" />
        <code class="mono-xs">{provider}</code>
      </li>
    {/each}
  </ul>
</Story>

<Story
  name="MCP server gallery"
  asChild
  play={async ({ canvas }) => {
    for (const server of mcpServers) {
      await expect(canvas.getByText(server.name)).toBeVisible()
    }
  }}
>
  <ul class="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
    {#each mcpServers as server (server.name)}
      <li class="flex items-center gap-3 rounded-xl border p-3">
        <McpServerIcon name={server.name} endpoint={server.endpoint} size="sm" />
        <McpServerIcon name={server.name} endpoint={server.endpoint} size="md" />
        <McpServerIcon name={server.name} endpoint={server.endpoint} size="lg" />
        <span class="text-sm font-semibold">{server.name}</span>
      </li>
    {/each}
  </ul>
</Story>
