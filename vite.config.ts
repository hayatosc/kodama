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
    ['variants', [{ match: 'objectValues', pathPattern: '^(?:base|variants\\..*)$' }]],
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
        specifier: './packages/ui/oxlint-tailwindcss-svelte.js',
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
          'better-tailwindcss/no-unknown-classes': [
            'error',
            {
              ...tailwindLintOptions,
              ignore: ['^prose$', '^(?:type|mono)-(?:xs|sm|base|lg|xl|2xl)(?:-semibold)?$'],
            },
          ],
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
                {
                  pattern: '^dark:',
                  message: 'Use semantic theme tokens instead of inline `dark:` overrides.',
                },
                {
                  pattern: '^transition-all$',
                  message:
                    'Animate specific properties (e.g. `transition-colors`) instead of `transition-all`.',
                },
                {
                  pattern: '\\[(?:#|(?:rgb|hsl|oklch)\\()',
                  message: 'Use semantic `@theme` color tokens instead of arbitrary colors.',
                },
                {
                  pattern: '^animate-(?:bounce|ping|pulse|spin)$',
                  message:
                    'Use Kodama `@theme` animations (e.g. `animate-spinner`, `animate-running`).',
                },
                {
                  pattern: '^z-\\[\\d+\\]$',
                  message: 'Avoid arbitrary z-index values.',
                },
                {
                  pattern: '^(?:min-|max-)?h-screen$',
                  message: 'Use `dvh` (`h-dvh` / `min-h-dvh`) instead of `h-screen`.',
                },
                {
                  pattern: '^backdrop-blur',
                  message: 'Avoid unrequested glassmorphism.',
                },
                {
                  pattern: '^(?:.*:)?-?(?:ml|mr|pl|pr)-',
                  message:
                    'Use logical spacing (`ms-`, `me-`, `ps-`, `pe-`) instead of `ml-`/`mr-`/`pl-`/`pr-`.',
                },
                {
                  pattern: '^(?:.*:)?text-(?:left|right)$',
                  message:
                    'Use logical alignment (`text-start` / `text-end`) instead of `text-left`/`text-right`.',
                },
                {
                  pattern: '^(?:.*:)?border-[lr](?:-|$)',
                  message:
                    'Use logical borders (`border-s` / `border-e`) instead of `border-l`/`border-r`.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/mcp/authorization/**/*.ts'],
        rules: {
          'no-restricted-properties': [
            'error',
            {
              property: 'split',
              message:
                'Split OAuth scopes only in oauth-http.ts, via oauthScopeTokens() or validOAuthScopeList(). String.split keeps a leading, trailing, or repeated space as an empty scope token, which the grant check treats as a scope change.',
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/mcp/authorization/oauth-http.ts'],
        rules: {
          'no-restricted-properties': [
            'error',
            {
              object: 'response',
              property: 'ok',
              message:
                'Compare response.status with the status this call accepts (200 for metadata and tokens, 201 for registration). response.ok is true for every 2xx, which accepted non-200 discovery metadata.',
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
