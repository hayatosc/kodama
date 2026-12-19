import { describe, expect, it } from 'vite-plus/test'
import { check, checkConfig, importsOf } from './check.ts'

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
      "import './side.ts'",
      "export { g } from './g.ts'",
      "const h = await import('./h.ts')",
    ].join('\n')
    expect(importsOf(source)).toEqual([
      { specifier: './a.ts', line: 1 },
      { specifier: './b.ts', line: 2 },
      { specifier: './c.ts', line: 3 },
      { specifier: './side.ts', line: 4 },
      { specifier: './g.ts', line: 5 },
      { specifier: './h.ts', line: 6 },
    ])
  })
})

describe('check', () => {
  it('enforces UI FSD layer order and @x cross-slice imports', () => {
    expect(
      rules({
        'packages/ui/src/shared/a.ts': "import { x } from '#entities/agent/index.js'",
        'packages/ui/src/entities/message/a.ts':
          "import { x } from '#entities/agent/index.js'\nimport { y } from '#entities/agent/@x/message.js'",
        'packages/ui/src/pages/a/A.svelte':
          '<script lang="ts">\n  import { x } from \'#shared/lib/utils.js\'\n</script>\n<p>x</p>',
        'packages/ui/src/shared/a.test.ts': "import { x } from '#entities/agent/index.js'",
      }),
    ).toEqual([
      'packages/ui/src/shared/a.ts:1 fsd-layers',
      'packages/ui/src/entities/message/a.ts:1 fsd-layers',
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
    expect(rules(files)).toEqual([
      '.github/workflows/a.yml:5 pinned-actions',
      '.github/workflows/a.yml:6 pinned-actions',
      '.github/actions/setup/action.yml:1 pinned-actions',
    ])
  })

  it('checks the deployment invariants', () => {
    const files: Record<string, string> = {
      'packages/agents/cloudflare.config.ts':
        'exports: { Agent: exports.durableObject({}), Other: exports.durableObject({}) },\nCREDENTIAL_KEK_V1: bindings.secret(),\nOPENAI_KEY: bindings.secret(),',
      'packages/ui/cloudflare.config.ts': 'BINDING: bindings.d1({ name: "bad" })',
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

  it('rejects raw errors and internal identifiers rendered in UI templates', () => {
    expect(
      rules({
        'packages/ui/src/pages/a/Bad.svelte': [
          '<script lang="ts">',
          '  const ok = reasonOf(error)',
          '</script>',
          '<p>{reasonOf(error)}</p>',
          '<code>{tool.modelName}</code>',
          '<p>Check AGENT_SERVICE and mcp-client.json</p>',
        ].join('\n'),
        'packages/ui/src/pages/a/Good.svelte': [
          '<script lang="ts">',
          '  const label = formatFailureReason(error)',
          '</script>',
          '<p>{label}</p>',
        ].join('\n'),
        'packages/ui/src/pages/a/Good.stories.svelte': '<p>mcp-client.json</p>',
      }),
    ).toEqual([
      'packages/ui/src/pages/a/Bad.svelte:4 ui-no-internal-noise',
      'packages/ui/src/pages/a/Bad.svelte:5 ui-no-internal-noise',
      'packages/ui/src/pages/a/Bad.svelte:6 ui-no-internal-noise',
      'packages/ui/src/pages/a/Bad.svelte:6 ui-no-internal-noise',
    ])
  })
})
