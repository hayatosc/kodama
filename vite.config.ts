import { readdirSync, readFileSync } from 'node:fs'
import svelteRecommended from '@rsvelte/oxlint-plugin/recommended.json' with { type: 'json' }
import { defineConfig } from 'vite-plus'

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const toEntryPattern = (names: string[]) =>
  [
    ...new Set(
      names.flatMap((name) =>
        name.endsWith('.ts') ? [name, name.slice(0, -3), `${name.slice(0, -3)}.js`] : [name],
      ),
    ),
  ]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|')

const agentEntries = readdirSync(new URL('./packages/agents/src/domains/agent', import.meta.url))
const curatorHostAgentEntryPattern = toEntryPattern(
  agentEntries.filter((name) => !['agent.ts', 'agent', 'runtime', 'runtime.ts'].includes(name)),
)
const runtimeAgentEntryPattern = toEntryPattern(
  agentEntries.filter((name) => !['runtime', 'runtime.ts'].includes(name)),
)

const nonMemoryCapabilityPattern = toEntryPattern(
  readdirSync(new URL('./packages/agents/src/domains/capabilities', import.meta.url)).filter(
    (name) => name !== 'memory',
  ),
)
const nonCuratorMemoryCapabilityPattern = toEntryPattern(
  readdirSync(new URL('./packages/agents/src/domains/capabilities/memory', import.meta.url)).filter(
    (name) => name !== 'curator',
  ),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const manifest: unknown = JSON.parse(
  readFileSync(new URL('./packages/agents/package.json', import.meta.url), 'utf8'),
)
if (!isRecord(manifest) || !isRecord(manifest['exports'])) {
  throw new TypeError('packages/agents/package.json must define exports')
}
const allowedUiExports = new Set(['protocol', 'events', 'mcp-presets'])
const restrictedAgentExports = Object.keys(manifest['exports'])
  .filter((key) => key.startsWith('./'))
  .map((key) => key.slice(2))
  .filter((key) => !allowedUiExports.has(key))
const restrictedUiAgentPattern = `^@kodama/agents(?:$|/(?:${[...restrictedAgentExports, 'src']
  .sort((a, b) => b.length - a.length)
  .map(escapeRegex)
  .join('|')})(?:/|$))`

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

const agentsSqlImportPatterns = [
  {
    regex: '\\.sql(?:\\?.*)?$',
    message: 'Import .sql query files only from feature queries/index.ts barrels.',
  },
]

const testingImportPattern = {
  regex: '(?:^|/)testing/|^#testing/',
  message: 'Shared test helpers (src/testing/) are never imported by production code.',
}

const memoryBoundaryPattern = {
  regex:
    '(?:^|/)(?:domains/)?(?:agent|capabilities|curator-host)/|(?:^|/)entrypoints/durable-object\\.ts$',
  message: 'domains/memory/ never imports the agent runtime, curator host or capabilities.',
}

const curatorHostBoundaryPattern = {
  regex: `(?:^|/)(?:domains/)?agent/(?:${curatorHostAgentEntryPattern})(?:/|$)|(?:^|/)(?:domains/)?capabilities/(?:(?:${nonMemoryCapabilityPattern})(?:/|$)|memory/(?:${nonCuratorMemoryCapabilityPattern})(?:/|$))|(?:^|/)entrypoints/durable-object\\.ts$`,
  message:
    'domains/curator-host/ imports only the Agent base class, agent runtime, and capabilities/memory/curator/ from agent and capabilities.',
}

const registryBoundaryPattern = {
  regex:
    '(?:^|/)(?:domains/)?(?:agent|credentials|curator-host)/|(?:^|/)entrypoints/durable-object\\.ts$',
  allowTypeImports: true,
  message: 'domains/registry/ imports no agent, curator host or credential runtime code.',
}

const objectStorageBoundaryPattern = {
  regex:
    '(?:^|/)(?:domains/)?(?:agent|capabilities|credentials|curator-host|mcp|memory|model-catalog|registry|reviews|workspaces)/|(?:^|/)(?:entrypoints|usecases)/',
  message: 'domains/object-storage/ is a leaf module shared by object roles.',
}

const uiBaseImportPatterns = [
  {
    regex: '^@lucide/svelte$',
    message:
      'Import each icon from `@lucide/svelte/icons/<name>`; the barrel makes dev and tests transform every icon.',
  },
  {
    regex: '^(?:clsx|tailwind-merge|tailwind-variants)(?:/.*)?$',
    message: 'Use `cn` and `variants` from `#shared/lib/utils.js` instead.',
  },
  {
    regex: restrictedUiAgentPattern,
    message:
      'The UI imports only protocol types, event validators and MCP presets from @kodama/agents.',
  },
]

const uiLegacyImports = [
  {
    name: 'svelte',
    importNames: ['getContext', 'setContext', 'hasContext', 'getAllContexts'],
    message: 'Use `createContext` from `svelte`.',
  },
  {
    name: 'svelte/store',
    message: 'Use $state in a `.svelte.ts` module.',
  },
  {
    name: 'svelte/legacy',
    message: 'Use runes.',
  },
  {
    name: '$app/stores',
    message: 'Use `$app/state`.',
  },
]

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
      'typescript/no-deprecated': 'error',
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
        specifier: './packages/ui/tools/oxlint-tailwindcss-svelte.js',
      },
      {
        name: 'kodama-svelte',
        specifier: './packages/ui/tools/oxlint-svelte.js',
      },
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
    overrides: [
      {
        files: [
          'packages/agents/src/**/*.ts',
          'packages/agents/cli/**/*.ts',
          'packages/ui/src/**/*.ts',
        ],
        rules: {
          'unicorn/filename-case': [
            'error',
            {
              case: 'kebabCase',
              ignore: ['^\\+', '\\.d(?:\\.sql)?\\.ts$'],
            },
          ],
        },
      },
      {
        files: ['packages/ui/src/**/*.ts', 'packages/ui/src/**/*.svelte'],
        rules: {
          'no-restricted-globals': [
            'error',
            {
              name: '$effect',
              message:
                'Use $derived, event handlers, {@attach}, createSubscriber, or #shared/lib/effects/.',
            },
          ],
          'no-restricted-imports': [
            'error',
            {
              paths: [
                {
                  name: 'svelte',
                  importNames: ['onMount', 'onDestroy'],
                  message: 'Use {@attach} or #shared/lib/effects/ (useMount, watch).',
                },
                ...uiLegacyImports,
              ],
              patterns: [...uiBaseImportPatterns, testingImportPattern],
            },
          ],
          'no-restricted-properties': [
            'error',
            {
              property: 'addEventListener',
              message: 'Use `on` from `svelte/events`.',
            },
            {
              property: 'removeEventListener',
              message: 'Use the cleanup function returned by `on` from `svelte/events`.',
            },
          ],
          'kodama-svelte/no-state-write-in-effect': 'error',
          'kodama-svelte/no-const-tag': 'error',
          'kodama-svelte/no-class-directive': 'error',
          'kodama-svelte/no-use-directive': 'error',
          'kodama-svelte/no-interpolated-style': 'error',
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
        files: [
          'packages/ui/src/**/*.test.ts',
          'packages/ui/src/**/*.stories.svelte',
          'packages/ui/src/testing/**/*.ts',
        ],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              paths: uiLegacyImports,
              patterns: uiBaseImportPatterns,
            },
          ],
        },
      },
      {
        files: ['packages/ui/src/shared/lib/effects/**/*.svelte.ts'],
        rules: {
          'no-restricted-globals': 'off',
        },
      },
      {
        files: ['packages/ui/src/**/*.server.ts'],
        rules: {
          'no-restricted-properties': 'off',
        },
      },
      {
        files: ['packages/agents/src/domains/mcp/authorization/**/*.ts'],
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
        files: ['packages/agents/src/domains/mcp/authorization/oauth-http.ts'],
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
              patterns: [...agentsSqlImportPatterns, testingImportPattern],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/shared/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                ...agentsSqlImportPatterns,
                testingImportPattern,
                {
                  regex:
                    '^(?:\\./)*\\.\\./(?:\\.\\./|shared/)*(?:domains|usecases|entrypoints|protocol|events|env|index)(?:\\.ts|\\.js)?(?:/|$)',
                  message: 'src/shared/ imports nothing outside src/shared/.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/agent/runtime/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                ...agentsSqlImportPatterns,
                testingImportPattern,
                {
                  regex: `^\\.\\./(?:${runtimeAgentEntryPattern})(?:/|$)`,
                  message:
                    'domains/agent/runtime/ never imports the agent or dedicated layers. Import storage from ../../object-storage/.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/memory/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [...agentsSqlImportPatterns, testingImportPattern, memoryBoundaryPattern],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/curator-host/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                ...agentsSqlImportPatterns,
                testingImportPattern,
                curatorHostBoundaryPattern,
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/registry/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [...agentsSqlImportPatterns, testingImportPattern, registryBoundaryPattern],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/usecases/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [...agentsSqlImportPatterns, testingImportPattern],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/capabilities/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                ...agentsSqlImportPatterns,
                testingImportPattern,
                {
                  regex:
                    '(?:^|/)(?:domains/)?(?:agent|curator-host)/|(?:^|/)entrypoints/durable-object\\.ts$',
                  message: 'domains/capabilities/ never imports agent or curator host code.',
                },
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/src/domains/object-storage/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                ...agentsSqlImportPatterns,
                testingImportPattern,
                objectStorageBoundaryPattern,
              ],
            },
          ],
        },
      },
      {
        files: ['packages/agents/**/*.test.ts', 'packages/agents/src/testing/**/*.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: agentsSqlImportPatterns,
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
        files: ['packages/agents/src/domains/object-storage/db.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: '\\.sql$',
                  message:
                    'db.ts may only import raw migration SQL files (?raw), never typed Reylo queries.',
                },
                {
                  regex: '(?:^|/)queries(?:/index(?:\\.ts|\\.js)?)?$',
                  message: 'db.ts never imports typed Reylo query barrels.',
                },
                testingImportPattern,
                objectStorageBoundaryPattern,
              ],
            },
          ],
        },
      },
    ],
  },
})
