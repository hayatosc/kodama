/** Format Svelte sources with the workspace's shared Vite+ formatting settings. @module */
import { execFileSync } from 'node:child_process'
import { globSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import config from '../vite.config.ts'

const require = createRequire(import.meta.url)
const tailwindSidecar = require.resolve('@rsvelte/fmt/lib/tailwind-sort.mjs')

// rsvelte-fmt reads JSON configuration, not vite.config.ts.
const directory = mkdtempSync(join(tmpdir(), 'kodama-format-svelte-'))
try {
  const configPath = join(directory, 'oxfmt.json')
  const fmtConfig =
    config.fmt &&
    typeof config.fmt.sortTailwindcss === 'object' &&
    config.fmt.sortTailwindcss !== null &&
    typeof config.fmt.sortTailwindcss.stylesheet === 'string'
      ? {
          ...config.fmt,
          sortTailwindcss: {
            ...config.fmt.sortTailwindcss,
            stylesheet: resolve(import.meta.dirname, '..', config.fmt.sortTailwindcss.stylesheet),
          },
        }
      : config.fmt
  writeFileSync(configPath, JSON.stringify(fmtConfig))
  execFileSync(
    'rsvelte-fmt',
    [
      '--config',
      configPath,
      ...process.argv.slice(2),
      ...globSync('packages/ui/**/*.svelte', {
        exclude: ['**/node_modules/**', '**/.svelte-kit/**', '**/storybook-static/**'],
      }),
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        RSVELTE_FMT_NODE: process.execPath,
        RSVELTE_FMT_TAILWIND_SIDECAR: tailwindSidecar,
      },
    },
  )
} finally {
  rmSync(directory, { recursive: true, force: true })
}
