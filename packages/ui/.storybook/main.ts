/**
 * Storybook for the Kodama UI mockups: components and screens rendered with mock data only.
 *
 * @module
 */

import { fileURLToPath } from 'node:url'
import type { StorybookConfig } from '@storybook/sveltekit'

const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(ts|svelte)'],
  addons: [
    '@storybook/addon-svelte-csf',
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-themes',
    '@storybook/addon-vitest',
  ],
  framework: '@storybook/sveltekit',
  core: { disableTelemetry: true },
  // Remote functions and `$app/paths` need the server; stories use stand-ins instead.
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
              '$app/paths': standIn('app-paths.ts'),
            },
          },
        }),
      },
    ],
  }),
}

function standIn(file: string): string {
  return fileURLToPath(new URL(`../src/testing/${file}`, import.meta.url))
}

export default config
