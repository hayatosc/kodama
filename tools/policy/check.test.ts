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
        'packages/ui/src/entities/workspace/model/state.ts':
          "const remote = () => import('../../../widgets/app-shell/api/workspace.remote.js')",
        'packages/ui/src/entities/message/a.ts':
          "import { x } from '#entities/agent/index.js'\nimport { y } from '#entities/agent/@x/message.js'",
        'packages/ui/src/pages/app-shell/ui/AppShell.svelte':
          "<script lang=\"ts\">\n  import { x } from '../../agent-chat/model/chat.js'\n  import { y } from '../../reviews/@x/app-shell.js'\n</script>\n<p>x</p>",
        'packages/ui/src/pages/a/A.svelte':
          '<script lang="ts">\n  import { x } from \'#shared/lib/utils.js\'\n</script>\n<p>x</p>',
        'packages/ui/src/shared/a.test.ts': "import { x } from '#entities/agent/index.js'",
      }),
    ).toEqual([
      'packages/ui/src/shared/a.ts:1 fsd-layers',
      'packages/ui/src/entities/workspace/model/state.ts:1 fsd-layers',
      'packages/ui/src/entities/message/a.ts:1 fsd-layers',
      'packages/ui/src/pages/app-shell/ui/AppShell.svelte:2 fsd-layers',
    ])
  })

  it('checks the deployment invariants', () => {
    const files: Record<string, string> = {
      'packages/agents/cloudflare.config.ts':
        'exports: { Agent: exports.durableObject({}), Other: exports.durableObject({}) },\nCREDENTIAL_KEK_V1: bindings.secret(),\nOPENAI_KEY: bindings.secret(),',
      'packages/ui/cloudflare.config.ts': 'BINDING: bindings.d1({ name: "bad" })',
      'packages/agents/src/domains/object-storage/db.ts': "{ name: '0000_init.sql', sql: m0000 },",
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

  it('applies agent layers to public barrels and package self-imports', () => {
    expect(
      rules({
        'packages/agents/src/domains/agent/a.ts': [
          "export { Agent } from '../../index.ts'",
          "const worker = import('@kodama/agents/worker')",
          "import type { Event } from '../../events.ts'",
        ].join('\n'),
        'packages/agents/src/usecases/a.ts': "import '../index.js'",
        'packages/agents/src/events.ts': "export * from './domains/agent/a.ts'",
        'packages/agents/src/protocol.ts': "export * from './usecases/a.ts'",
        'packages/agents/src/shared/a.ts': "import '@kodama/agents/protocol'",
        'packages/agents/src/index.ts': "export * from './entrypoints/worker.ts'",
      }),
    ).toEqual([
      'packages/agents/src/domains/agent/a.ts:1 agents-domains-no-upward',
      'packages/agents/src/domains/agent/a.ts:2 agents-domains-no-upward',
      'packages/agents/src/usecases/a.ts:1 agents-usecases-no-upward',
      'packages/agents/src/events.ts:1 agents-protocol-boundary',
      'packages/agents/src/protocol.ts:1 agents-protocol-boundary',
      'packages/agents/src/shared/a.ts:1 agents-shared-no-upward-imports',
    ])
  })

  it('checks normalized domain paths, directory barrels and SQL loader suffixes', () => {
    const domains = 'packages/agents/src/domains/'
    const imports = (...paths: string[]) => paths.map((path) => `import '${path}'`).join('\n')
    expect(
      rules({
        [`${domains}curator-host/config.ts`]: imports(
          '../agent/runtime/../config.ts',
          '../capabilities/memory/curator/../remember.ts',
          '../capabilities',
          '../agent/agent.js',
          '../agent/runtime/status.ts',
          '../capabilities/memory/curator/records.ts',
        ),
        [`${domains}memory/a.ts`]: imports(
          '../capabilities',
          '../../entrypoints/durable-object.js',
        ),
        [`${domains}agent/runtime/a.ts`]: imports(
          './../config.ts',
          '../../agent/config.js',
          '../runtime/status.ts',
          '@kodama/agents/worker',
        ),
        [`${domains}object-storage/db.ts`]: imports(
          '../capabilities',
          './queries/index.js',
          './queries/list.sql?reylo',
          './queries/list.sql?raw',
          '../../../sql/durable-object/migrations/0000_init.sql?raw',
        ),
        'packages/agents/src/shared/b.ts': imports('.././protocol.ts', '@kodama/agents/worker'),
      }),
    ).toEqual([
      `${domains}curator-host/config.ts:1 agents-curator-host-boundary`,
      `${domains}curator-host/config.ts:2 agents-curator-host-boundary`,
      `${domains}curator-host/config.ts:3 agents-curator-host-boundary`,
      `${domains}memory/a.ts:1 agents-memory-boundary`,
      `${domains}memory/a.ts:2 agents-domains-no-upward`,
      `${domains}agent/runtime/a.ts:1 agents-runtime-boundary`,
      `${domains}agent/runtime/a.ts:2 agents-runtime-boundary`,
      `${domains}agent/runtime/a.ts:4 agents-domains-no-upward`,
      `${domains}object-storage/db.ts:1 agents-object-storage-leaf`,
      `${domains}object-storage/db.ts:2 agents-storage-migrations-only`,
      `${domains}object-storage/db.ts:3 agents-storage-migrations-only`,
      `${domains}object-storage/db.ts:4 agents-storage-migrations-only`,
      'packages/agents/src/shared/b.ts:1 agents-shared-no-upward-imports',
      'packages/agents/src/shared/b.ts:2 agents-shared-no-upward-imports',
    ])
  })

  it('applies domain restrictions to sibling modules and SQL loader imports', () => {
    const domains = 'packages/agents/src/domains/'
    expect(
      rules({
        [`${domains}agent/runtime.ts`]: "import './config.ts'",
        [`${domains}memory.ts`]: "import './capabilities'\nimport './agent/config.mjs'",
        [`${domains}curator-host.ts`]: "import './agent/config.ts'",
        [`${domains}object-storage/db.ts`]:
          "import './queries.js'\nimport './queries.ts'\nimport './queries.mjs'\nimport './queries.tsx'",
        [`${domains}object-storage/loader.ts`]:
          "import './secret.sql?raw'\nimport './plain.sql'\nimport './queries/index.ts'",
        [`${domains}object-storage/queries/index.ts`]: "import './get.sql'",
      }),
    ).toEqual([
      `${domains}agent/runtime.ts:1 agents-runtime-boundary`,
      `${domains}memory.ts:1 agents-memory-boundary`,
      `${domains}memory.ts:2 agents-memory-boundary`,
      `${domains}curator-host.ts:1 agents-curator-host-boundary`,
      `${domains}object-storage/db.ts:1 agents-storage-migrations-only`,
      `${domains}object-storage/db.ts:2 agents-storage-migrations-only`,
      `${domains}object-storage/db.ts:3 agents-storage-migrations-only`,
      `${domains}object-storage/db.ts:4 agents-storage-migrations-only`,
      `${domains}object-storage/loader.ts:1 agents-storage-no-sql-loaders`,
      `${domains}object-storage/loader.ts:2 agents-storage-no-sql-loaders`,
    ])
  })

  it.each(['ts', 'js', 'mts', 'mjs', 'cts', 'cjs', 'tsx', 'jsx'])(
    'checks .%s domain modules as both sources and targets',
    (ext) => {
      const root = 'packages/agents/src/domains/'
      const memory = `${root}memory.${ext}`
      const storage = `${root}object-storage.${ext}`
      const capabilities = `${root}capabilities.${ext}`
      expect(
        rules({
          [memory]: `import './agent.${ext}'`,
          [storage]: `import './agent/config.${ext}'`,
          [capabilities]: `import type { Queries } from './object-storage/queries.${ext}'`,
          [`${root}object-storage/db.${ext}`]: `import type { Queries } from './queries.${ext}'`,
          [`${root}object-storage/store.${ext}`]: `import '../object-storage.${ext}'\nimport '../object-storage'`,
          [`${root}memory.test.${ext}`]: `import './agent.${ext}'`,
        }),
      ).toEqual([
        `${memory}:1 agents-memory-boundary`,
        `${storage}:1 agents-object-storage-leaf`,
        `${capabilities}:1 agents-no-sql-in-capabilities`,
        `${root}object-storage/db.${ext}:1 agents-storage-migrations-only`,
      ])
    },
  )

  it('enforces packages/agents layer and boundary rules', () => {
    expect(
      rules({
        'packages/agents/src/shared/a.ts': "import { x } from '../protocol.ts'",
        'packages/agents/src/protocol/a.ts': "import { x } from '../domains/agent/agent.ts'",
        'packages/agents/src/domains/agent/a.ts': [
          "import { x } from '../../usecases/purge.ts'",
          "import { y } from '../../entrypoints/worker.ts'",
        ].join('\n'),
        'packages/agents/src/usecases/a.ts': "import { x } from '../entrypoints/worker.ts'",
        'packages/agents/src/domains/mcp/a.ts': "import { x } from '../capabilities/web/fetch.ts'",
        'packages/agents/src/domains/capabilities/a.ts':
          "import { x } from '../object-storage/queries/index.ts'\nimport { y } from '../object-storage/queries.mjs'",
        'packages/agents/src/domains/object-storage/a.ts':
          "import { x } from '../agent/runtime/inputs.ts'",
        'packages/agents/src/domains/credentials/a.ts': "import http from 'node:http'",
        'packages/agents/src/usecases/ok.ts': "import { x } from '../domains/agent/agent.ts'",
        'packages/agents/src/domains/agent/ok.ts': "import { x } from '../../protocol.ts'",
        'packages/agents/src/protocol/ok.ts': "import { x } from '../shared/errors.ts'",
      }),
    ).toEqual([
      'packages/agents/src/shared/a.ts:1 agents-shared-no-upward-imports',
      'packages/agents/src/protocol/a.ts:1 agents-protocol-boundary',
      'packages/agents/src/domains/agent/a.ts:1 agents-domains-no-upward',
      'packages/agents/src/domains/agent/a.ts:2 agents-domains-no-upward',
      'packages/agents/src/usecases/a.ts:1 agents-usecases-no-upward',
      'packages/agents/src/domains/mcp/a.ts:1 agents-no-mcp-to-web',
      'packages/agents/src/domains/capabilities/a.ts:1 agents-no-sql-in-capabilities',
      'packages/agents/src/domains/capabilities/a.ts:2 agents-no-sql-in-capabilities',
      'packages/agents/src/domains/object-storage/a.ts:1 agents-object-storage-leaf',
      'packages/agents/src/domains/credentials/a.ts:1 agents-no-node-http-in-src',
    ])
  })
})
