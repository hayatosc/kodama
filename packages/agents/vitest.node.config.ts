import reylo from 'reylo/vite'
import { defineConfig } from 'vite-plus'

export const nodeTestFiles = [
  'cli/command.test.ts',
  'cli/deploy.test.ts',
  'cli/index.test.ts',
  'cli/local-login.test.ts',
  'cli/mcp-login.test.ts',
  'cli/migrate.test.ts',
  'cli/prepare-reylo.test.ts',
  'cli/stream.test.ts',
  'cli/token.test.ts',
  'src/domains/agent/scheduling/cron-properties.test.ts',
  'src/domains/agent/scheduling/schedule-spec-properties.test.ts',
  'src/domains/credentials/chatgpt-refresh.test.ts',
  'src/domains/credentials/encryption.test.ts',
  'src/domains/credentials/provider-catalog.test.ts',
  'src/domains/mcp/authorization/oauth-http.test.ts',
  'src/domains/mcp/authorization/oauth-scope-traces.test.ts',
  'src/domains/mcp/connection/transport.test.ts',
  'src/domains/mcp/registration/chat-tool.test.ts',
  'src/domains/mcp/registration/definitions.test.ts',
  'src/domains/memory/extraction/records.test.ts',
  'src/domains/memory/jobs.test.ts',
  'src/domains/memory/skills.test.ts',
  'src/domains/capabilities/web/providers/keyless.test.ts',
  'src/domains/capabilities/web/search-result.test.ts',
  'src/domains/capabilities/web/search.test.ts',
  'src/protocol/validation.test.ts',
  'src/shared/**/*.test.ts',
  'src/testing/itf-traces.test.ts',
]

export default defineConfig({
  plugins: [reylo()],
  test: {
    name: 'node',
    environment: 'node',
    fileParallelism: false,
    include: nodeTestFiles,
  },
})
