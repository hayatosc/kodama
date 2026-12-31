import { fileURLToPath } from 'node:url'
import type { StorybookConfig } from '@storybook/sveltekit'

const config: StorybookConfig = {
  stories: ['./**/*.mdx', '../src/**/*.stories.@(ts|svelte)'],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-themes',
    '@storybook/addon-vitest',
  ],
  framework: '@storybook/sveltekit',
  core: { disableTelemetry: true },
  viteFinal: (vite) => ({
    ...vite,
    plugins: [
      ...(vite.plugins ?? []),
      {
        name: 'kodama:storybook-stand-ins',
        config: () => ({
          resolve: {
            alias: {
              '../api/settings.remote.js': standIn('settings-remote.ts'),
              '../api/workspace.remote.js': standIn('workspace-remote.ts'),
              '../api/upload.js': standIn('workspace-remote.ts'),
              '../model/mcp-authorization.js': standIn('settings-remote.ts'),
              '../api/agent-management.remote.js': standIn('settings-remote.ts'),
              '#features/manage-agent/api/agent-management.remote.js':
                standIn('settings-remote.ts'),
              '$app/paths': standIn('app-paths.ts'),
            },
          },
        }),
      },
    ],
  }),
  storySorts: [
    {
      order: [
        'Introduction',
        'Screens',
        [
          'Main screen',
          'Workspace',
          'Empty states',
          'Status banners',
          'Transcript',
          'SettingsDialog',
          'McpConnectPage',
          'McpResultPage',
        ],
        'Kodama',
        [
          'Sidebar',
          'ProfilePanel',
          'AgentCreateMenu',
          'AgentMenu',
          'AgentAvatar',
          'AvatarPicker',
          'Birdhouse',
          'StatusBadge',
          'ActivityFeed',
          'Composer',
          'Message',
          'ToolCall',
          'ApprovalRequest',
          'Prose',
          'Streamdown',
          'Artifact card',
          'Artifact preview',
          'WorkspaceCreateDialog',
          'WorkspaceRoom',
          'HandoffCards',
          'WorkPanel',
          'Provider icons',
        ],
        'Patterns',
        'Primitives',
        'Foundations',
      ],
    },
  ],
}

function standIn(file: string): string {
  return fileURLToPath(new URL(`../src/testing/${file}`, import.meta.url))
}

export default config
