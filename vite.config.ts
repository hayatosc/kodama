/**
 * Vite+ settings of the workspace: Oxfmt formatting (`vp fmt`) and type-aware Oxlint (`vp lint`).
 *
 * @module
 */
import svelteRecommended from '@rsvelte/oxlint-plugin/recommended.json' with { type: 'json' }
import { defineConfig } from 'vite-plus'

const svelteRules = Object.fromEntries(
  Object.entries(svelteRecommended.rules).map(([name, severity]) => {
    if (severity !== 'error' && severity !== 'warn' && severity !== 'off') {
      throw new TypeError(`Unsupported Svelte rule severity: ${severity}`)
    }
    return [name, severity] as const
  }),
)

const tailwindLintOptions = {
  cwd: './packages/ui',
  entryPoint: './src/app/styles/index.css',
  callees: [
    ['cn', [{ match: 'strings' }]],
    ['variants', [{ match: 'objectValues' }, { match: 'strings' }]],
  ],
  attributes: ['class', 'valueClass'],
}

export default defineConfig({
  fmt: {
    semi: false,
    singleQuote: true,
    trailingComma: 'all',
    printWidth: 100,
    svelte: true,
    sortTailwindcss: {
      stylesheet: './packages/ui/src/app/styles/index.css',
      functions: ['cn', 'variants'],
      attributes: ['valueClass'],
    },
    overrides: [
      {
        files: ['packages/ui/**/*.{ts,svelte}'],
        options: {
          sortImports: {
            newlinesBetween: false,
            groups: [
              'builtin',
              'external',
              ['internal', 'subpath'],
              ['parent', 'sibling', 'index'],
              'style',
              'type',
              'unknown',
            ],
          },
        },
      },
    ],
    ignorePatterns: [
      'pnpm-lock.yaml',
      'design/**',
      'packages/ui/src/shared/styles/tokens.css',
      '.agents/**',
      '.codex/**',
      '.aws/**',
    ],
  },
  lint: {
    plugins: ['typescript', 'unicorn', 'oxc'],
    categories: {
      correctness: 'error',
    },
    ignorePatterns: ['**/.cloudflare/**', '**/.wrangler/**', '**/.reylo/**'],
    rules: {
      ...svelteRules,
      'typescript/no-explicit-any': 'error',
      'typescript/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': true,
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
        },
      ],
      'typescript/consistent-type-assertions': [
        'error',
        {
          assertionStyle: 'never',
        },
      ],
      'typescript/no-unsafe-type-assertion': 'error',
      'typescript/no-unnecessary-type-assertion': 'error',
      'typescript/consistent-type-imports': 'error',
      'typescript/no-floating-promises': 'error',
      'typescript/no-non-null-assertion': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      '@rsvelte/oxlint-plugin',
      {
        name: 'better-tailwindcss',
        specifier:
          './packages/ui/node_modules/eslint-plugin-better-tailwindcss/lib/configs/config.js',
      },
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
    overrides: [
      {
        files: ['packages/ui/src/**/*.ts', 'packages/ui/src/**/*.svelte'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: '^(?:clsx|tailwind-merge|tailwind-variants)(?:/.*)?$',
                  message: 'Use `cn` and `variants` from `#shared/lib/utils.js` instead.',
                },
              ],
            },
          ],
          'better-tailwindcss/no-duplicate-classes': ['error', tailwindLintOptions],
          'better-tailwindcss/no-conflicting-classes': ['error', tailwindLintOptions],
          'better-tailwindcss/no-deprecated-classes': ['error', tailwindLintOptions],
          'better-tailwindcss/no-unnecessary-whitespace': ['error', tailwindLintOptions],
          'better-tailwindcss/enforce-shorthand-classes': ['error', tailwindLintOptions],
          'better-tailwindcss/enforce-canonical-classes': ['error', tailwindLintOptions],
          'better-tailwindcss/no-restricted-classes': [
            'error',
            {
              ...tailwindLintOptions,
              restrict: [
                {
                  pattern: '\\[\\d+(?:\\.\\d+)?px\\]',
                  message:
                    'Use Tailwind spacing tokens or @theme tokens instead of arbitrary px values.',
                },
                {
                  pattern: "^\\[&_svg:not\\(\\[class\\*='size-'\\]\\)\\]",
                  message: 'Base `.lucide` sizing already handles default 16px icons.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/**/*.ts', 'packages/agents/cli/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: '\\.sql(?:\\?.*)?$',
                  message: 'Import .sql query files only from feature queries/index.ts barrels.',
                },
                {
                  regex: '(?:^|/)queries(?:/index\\.ts)?$',
                  message: 'Import queries/index.ts barrels only from *.repository.ts modules.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/**/*.repository.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: '\\.sql(?:\\?.*)?$',
                  message:
                    'Repositories must import queries from their feature queries/index.ts barrel rather than .sql files directly.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/**/queries/index.ts'],
        rules: {
          'no-restricted-imports': 'off',
        },
      },
      {
        files: ['packages/agents/src/agent/local-db/local.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: '\\.sql$',
                  message:
                    'local.ts may only import raw migration SQL files (?raw), never typed Reylo queries.',
                },
                {
                  regex: '(?:^|/)queries(?:/index\\.ts)?$',
                  message: 'Import queries/index.ts barrels only from *.repository.ts modules.',
                },
              ],
            },
          ],
        },
      },
    ],
  },
})
