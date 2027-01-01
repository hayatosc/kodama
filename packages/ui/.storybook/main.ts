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
            alias: [
              { find: /^.*\/settings\.remote\.js$/, replacement: standIn('settings-remote.ts') },
              { find: /^.*\/workspace\.remote\.js$/, replacement: standIn('workspace-remote.ts') },
              {
                find: '#widgets/app-shell/@x/workspace-work-panel.js',
                replacement: standIn('workspace-remote.ts'),
              },
              {
                find: /^.*\/mcp-authorization\.js$/,
                replacement: standIn('settings-remote.ts'),
              },
              {
                find: /^.*\/agent-management\.remote\.js$/,
                replacement: standIn('settings-remote.ts'),
              },
              { find: /^\$app\/paths$/, replacement: standIn('app-paths.ts') },
            ],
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
