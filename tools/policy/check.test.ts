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
          "import { x } from '../object-storage/queries/index.ts'",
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
      'packages/agents/src/domains/object-storage/a.ts:1 agents-object-storage-leaf',
      'packages/agents/src/domains/credentials/a.ts:1 agents-no-node-http-in-src',
    ])
  })
})
