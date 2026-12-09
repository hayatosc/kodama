/** Run UI unit tests in Node and story interaction tests in Chromium. @module */
import { fileURLToPath } from 'node:url'
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite-plus'
import { playwright } from 'vite-plus/test/browser-playwright'

// Unit tests run in Node. The SvelteKit plugin compiles rune modules (`*.svelte.ts`) so their
// logic can be tested here too. Stories with a `play` function are the screens' interaction
// tests; Storybook builds them with its own config, stand-ins included.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [sveltekit()],
        test: { name: 'unit', include: ['src/**/*.test.ts'] },
      },
      {
        // Storybook's own Vite config, so stories are styled and compiled as in Storybook.
        extends: './vite.config.ts',
        plugins: [
          storybookTest({ configDir: fileURLToPath(new URL('.storybook', import.meta.url)) }),
        ],
        // Without this, Vite discovers story dependencies mid-run and reloads the page to
        // "No Preview" under a running test. Holding the crawl finishes that discovery first.
        optimizeDeps: {
          entries: ['src/**/*.stories.svelte', '.storybook/preview.ts'],
          holdUntilCrawlEnd: true,
        },
        test: {
          name: 'storybook',
          setupFiles: ['./.storybook/vitest.setup.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})
