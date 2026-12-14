/** Each policy rule fires on a minimal violating fixture and stays quiet on the allowed form. @module */
import { describe, expect, it } from 'vite-plus/test'
import { check, checkConfig, importsOf } from './check.ts'

const HEADER = '/** Fixture. @module */\n'

function rules(files: Record<string, string>): string[] {
  return check(Object.keys(files), (file) => files[file] ?? '').map(
    (violation) => `${violation.file}:${violation.line} ${violation.rule}`,
  )
}

describe('importsOf', () => {
  it('reads value, type-only, inline-type, side-effect, re-export and dynamic imports', () => {
    const source = [
      "import { a } from './a.ts'",
      "import type { B } from './b.ts'",
      "import { type C, type D } from './c.ts'",
      "import { type E, f } from './e.ts'",
      "import './side.ts'",
      "export { g } from './g.ts'",
      "const h = await import('./h.ts')",
    ].join('\n')
    expect(importsOf(source)).toEqual([
      { specifier: './a.ts', line: 1, typeOnly: false },
      { specifier: './b.ts', line: 2, typeOnly: true },
      { specifier: './c.ts', line: 3, typeOnly: true },
      { specifier: './e.ts', line: 4, typeOnly: false },
      { specifier: './side.ts', line: 5, typeOnly: false },
      { specifier: './g.ts', line: 6, typeOnly: false },
      { specifier: './h.ts', line: 7, typeOnly: false },
    ])
  })
})

describe('check', () => {
  it('enforces the agents layer boundaries', () => {
    expect(
      rules({
        'packages/agents/src/lib/a.ts': `${HEADER}import { x } from '../agent/agent.ts'`,
        'packages/agents/src/agent/runtime/a.ts': `${HEADER}import { x } from '../agent.ts'\nimport { y } from '../local-db/local.ts'`,
        'packages/agents/src/memory/a.ts': `${HEADER}import { x } from '../agent/agent.ts'\nimport { y } from '../agent/local-db/local.ts'\nimport { z } from '../tools/index.ts'`,
        'packages/agents/src/control-plane/a.ts': `${HEADER}import { x } from '../agent/agent.ts'\nimport type { Y } from '../agent/local-db/usage.repository.ts'`,
        'packages/agents/src/control-plane/workflows/a.ts': `${HEADER}import { x } from '../../agent/agent.ts'`,
        'packages/agents/src/tools/a.ts': `${HEADER}import { x } from '../agent/agent.ts'\nimport { y } from '../agent/local-db/local.ts'`,
        'packages/agents/src/agent/a.ts': `${HEADER}import { x } from '../testing/rpc.ts'`,
        'packages/agents/src/agent/a.test.ts': "import { x } from '../testing/rpc.ts'",
      }),
    ).toEqual([
      'packages/agents/src/lib/a.ts:2 lib-is-leaf',
      'packages/agents/src/agent/runtime/a.ts:2 runtime-is-shared',
      'packages/agents/src/memory/a.ts:2 memory-boundary',
      'packages/agents/src/memory/a.ts:4 memory-boundary',
      'packages/agents/src/control-plane/a.ts:2 control-plane-boundary',
      'packages/agents/src/tools/a.ts:2 tools-no-agent-classes',
      'packages/agents/src/agent/a.ts:2 testing-only-in-tests',
    ])
  })

  it('enforces UI protocol imports and FSD layers', () => {
    expect(
      rules({
        'packages/ui/src/shared/a.ts': `${HEADER}import { x } from '#entities/agent/index.js'`,
        'packages/ui/src/entities/message/a.ts': `${HEADER}import { x } from '#entities/agent/index.js'\nimport { y } from '#entities/agent/@x/message.js'`,
        'packages/ui/src/pages/a/a.ts': `${HEADER}import { x } from '#shared/lib/utils.js'\nimport type { P } from '@kodama/agents/protocol'\nimport { q } from '@kodama/agents/protocol'\nimport type { R } from '@kodama/agents/src/index.ts'`,
        'packages/ui/src/pages/a/A.svelte':
          '<script lang="ts">\n  import { x } from \'#testing/workspace.js\'\n</script>\n<p>x</p>',
      }),
    ).toEqual([
      'packages/ui/src/shared/a.ts:2 fsd-layers',
      'packages/ui/src/entities/message/a.ts:2 fsd-layers',
      'packages/ui/src/pages/a/a.ts:4 ui-agents-protocol-types',
      'packages/ui/src/pages/a/a.ts:5 ui-agents-protocol-types',
      'packages/ui/src/pages/a/A.svelte:2 testing-only-in-tests',
    ])
  })

  it('requires TSDoc headers and export docs, and kebab-case file names', () => {
    expect(
      rules({
        'packages/agents/src/a.ts': "export const x = 1\nexport type { Y } from './y.ts'",
        'packages/agents/src/b.ts': `${HEADER}/** Documented. */\nexport function b() {}\nexport type C = string`,
        'packages/agents/src/camelCase.ts': HEADER,
        'packages/agents/src/a.test.ts': 'export const x = 1',
      }),
    ).toEqual([
      'packages/agents/src/a.ts:1 tsdoc-module',
      'packages/agents/src/a.ts:1 tsdoc-export',
      'packages/agents/src/b.ts:4 tsdoc-export',
      'packages/agents/src/camelCase.ts:1 kebab-filename',
    ])
  })

  it('allows <style> and <svg> only in the illustrations', () => {
    expect(
      rules({
        'packages/ui/src/shared/ui/Button.svelte':
          '<button>x</button>\n<style>b{}</style>\n<svg></svg>',
        'packages/ui/src/entities/agent/ui/Bird.svelte': '<svg></svg>\n<style>b{}</style>',
        'packages/ui/src/entities/message/ui/Prose.svelte': '<style>b{}</style>',
        'packages/ui/src/shared/ui/Button.stories.svelte': '<svg></svg>',
      }),
    ).toEqual([
      'packages/ui/src/shared/ui/Button.svelte:2 svelte-no-style',
      'packages/ui/src/shared/ui/Button.svelte:3 svelte-no-svg',
    ])
  })

  it('refuses tracked plan folders, package docs and secrets', () => {
    expect(
      rules({
        'plans/next.md': '',
        'docs/archive/old.md': '',
        'packages/agents/NOTES.md': '',
        'packages/ui/README.md': '',
        'packages/agents/.dev.vars': '',
        'packages/agents/.dev.vars.example': '',
        'packages/agents/src/memory/archive/reader.ts': HEADER,
      }),
    ).toEqual([
      'plans/next.md:1 no-plan-folders',
      'docs/archive/old.md:1 no-plan-folders',
      'packages/agents/NOTES.md:1 docs-location',
      'packages/agents/.dev.vars:1 no-secrets',
    ])
  })

  it('requires remote workflow actions pinned to a commit SHA', () => {
    const files: Record<string, string> = {
      '.github/workflows/a.yml': [
        'steps:',
        '  - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
        '  - uses: ./.github/actions/setup',
        '  - name: Run',
        '    uses: vendor/action@v0',
        "  - uses: 'other/action@main'",
      ].join('\n'),
      '.github/actions/setup/action.yml': '    - uses: jdx/mise-action@v2',
    }
    expect(
      check(Object.keys(files), (file) => files[file] ?? '').map(
        (violation) => `${violation.file}:${violation.line} ${violation.rule}`,
      ),
    ).toEqual([
      '.github/workflows/a.yml:5 pinned-actions',
      '.github/workflows/a.yml:6 pinned-actions',
      '.github/actions/setup/action.yml:1 pinned-actions',
    ])
  })

  it('checks the deployment invariants', () => {
    const files: Record<string, string> = {
      'packages/agents/cloudflare.config.ts':
        'exports: { Agent: exports.durableObject({}), Other: exports.durableObject({}) },\nCREDENTIAL_KEK_V1: bindings.secret(),\nOPENAI_KEY: bindings.secret(),',
      'packages/ui/wrangler.jsonc': '{ "d1_databases": [] }',
      'packages/agents/src/agent/local-db/local.ts': "{ name: '0000_init.sql', sql: m0000 },",
      'packages/agents/sql/durable-object/migrations/0000_init.sql': '',
      'packages/agents/sql/durable-object/migrations/0001_next.sql': '',
    }
    const read = (file: string) => files[file] ?? ''
    expect(checkConfig(Object.keys(files), read).map((violation) => violation.rule)).toEqual([
      'single-durable-object',
      'only-kek-secret',
      'ui-no-d1',
      'local-migrations-listed',
    ])
  })
})
