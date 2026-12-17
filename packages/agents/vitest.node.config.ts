/** Portable unit tests and native CLI tests, without Worker bindings or database setup. @module */
import reylo from 'reylo/vite'
import { defineConfig } from 'vite-plus'

/** Reviewed portable tests; unlisted tests default to the real Workers integration project. */
export const nodeTestFiles = [
  'cli/command.test.ts',
  'cli/index.test.ts',
  'cli/mcp-login.test.ts',
  'cli/migrate.test.ts',
  'cli/stream.test.ts',
  'cli/token.test.ts',
  // Interval ticks are BigInt arithmetic. Cron and calendar schedule tests stay
  // on workerd because they call the native Temporal global.
  'src/agent/cron.pbt.test.ts',
  'src/agent/schedule-spec.oracle.test.ts',
  'src/agent/schedule-spec.pbt.test.ts',
  'src/credentials/encryption.test.ts',
  'src/credentials/local-login.test.ts',
  'src/credentials/oauth-refresh.test.ts',
  'src/credentials/provider-catalog.test.ts',
  'src/credentials/refresh.test.ts',
  'src/lib/*.test.ts',
  'src/mcp/authorization/oauth-http.test.ts',
  'src/mcp/authorization/oauth-scope.itf.test.ts',
  'src/testing/itf-traces.test.ts',
  'src/mcp/connection/transport.test.ts',
  'src/mcp/registration/chat-tool.test.ts',
  'src/mcp/registration/definitions.test.ts',
  'src/memory/extraction/records.test.ts',
  'src/memory/jobs.test.ts',
  'src/memory/skills.test.ts',
  'src/tools/web/providers/keyless.test.ts',
  'src/tools/web/search-result.test.ts',
  'src/tools/web/search.test.ts',
  'src/tools/web/url.test.ts',
  'src/tools/web/url.oracle.test.ts',
  'src/validation.test.ts',
]

export default defineConfig({
  plugins: [reylo()],
  test: {
    name: 'node',
    environment: 'node',
    // Real OAuth callback tests share the fixed loopback port 1455.
    fileParallelism: false,
    include: nodeTestFiles,
  },
})
