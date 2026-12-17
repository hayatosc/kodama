/**
 * Worker bindings, secrets, and the Durable Object's SQLite storage.
 *
 * @module
 */
import { bindings, defineConfig, defineWorker, exports, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }
import * as cliEntrypoint from './cli/worker.ts' with { type: 'cf-worker' }
import { createLocalToken } from './cli/token.ts'

const agentWorker = defineWorker({
  name: 'kodama-agents',
  entrypoint,
  // Newest compatibility date workerd 1.20261207.1 supports. `temporal` is the
  // default from 2026-12-01, so it is not set here. `global_fetch_strictly_public`
  // has no enable date and stays explicit.
  compatibilityDate: '2026-12-07',
  compatibilityFlags: ['global_fetch_strictly_public'],
  exports: {
    Agent: exports.durableObject({ storage: 'sqlite' }),
  },
  // Daily maintenance; the steps are listed on `AgentService.scheduled` in src/index.ts.
  triggers: [triggers.scheduled({ schedule: '17 3 * * *' })],
  workersDev: false,
  observability: { enabled: true },
})

/** The agent Worker with its bindings and secrets. */
export const agentConfig = defineWorker({
  ...agentWorker,
  env: {
    AGENTS: bindings.durableObject<typeof agentWorker, 'Agent'>({
      worker: agentWorker,
      exportName: 'Agent',
    }),
    /** The management database: the agent registry, configuration versions, members, and audit. */
    MANAGEMENT_DB: bindings.d1({ name: 'kodama-management' }),
    /** Long-term memory. */
    MEMORY_DB: bindings.d1({ name: 'kodama-memory' }),
    ARCHIVE: bindings.r2({ name: 'kodama-archive' }),
    CODE_LOADER: bindings.workerLoader(),
    CREDENTIAL_KEK_V1: bindings.secret(),
    // Canonical UI origin for Web UI OAuth; fails closed when empty until explicitly configured.
    KODAMA_UI_ORIGIN: bindings.text<string>(''),
    DEFAULT_MODEL_PROVIDER: bindings.text('openai'),
    DEFAULT_MODEL_ID: bindings.text('gpt-6-luna'),
    // The memory agent's initial model, read by the seed; empty values use the default model above.
    MEMORY_MODEL_PROVIDER: bindings.text(''),
    MEMORY_MODEL_ID: bindings.text(''),
    CLI_TOKEN: bindings.text(''),
  },
})

export default defineConfig({
  worker: ({ mode }) => ({
    ...agentConfig,
    entrypoint: mode === 'development' ? cliEntrypoint : entrypoint,
    env: {
      ...agentConfig.env,
      CLI_TOKEN: bindings.text(mode === 'development' ? createLocalToken() : ''),
      // Dev-only OpenAI base URL override for browser e2e (fake provider). The binding exists
      // solely in the development config and only when the host env var is set; production
      // builds have no OPENAI_BASE_URL binding at all.
      ...(mode === 'development' && process.env.KODAMA_E2E_OPENAI_BASE_URL
        ? { OPENAI_BASE_URL: bindings.text(process.env.KODAMA_E2E_OPENAI_BASE_URL) }
        : {}),
      // Browser e2e passes its test vault key through the host env so no .dev.vars file in the
      // developer's tree is created or read by the e2e servers.
      ...(mode === 'development' && process.env.KODAMA_E2E_KEK
        ? { CREDENTIAL_KEK_V1: bindings.text(process.env.KODAMA_E2E_KEK) }
        : {}),
      // Dev-only clock offset / extract-idle overrides for browser e2e (host env gated,
      // binding absent in production builds; see env.ts resolvers).
      ...(mode === 'development' && process.env.KODAMA_E2E_CLOCK_OFFSET_MS
        ? { KODAMA_CLOCK_OFFSET_MS: bindings.text(process.env.KODAMA_E2E_CLOCK_OFFSET_MS) }
        : {}),
      ...(mode === 'development' && process.env.KODAMA_E2E_EXTRACT_IDLE_DELAY_MS
        ? {
            KODAMA_EXTRACT_IDLE_DELAY_MS: bindings.text(
              process.env.KODAMA_E2E_EXTRACT_IDLE_DELAY_MS,
            ),
          }
        : {}),
      ...(mode === 'development' && process.env.KODAMA_UI_ORIGIN
        ? { KODAMA_UI_ORIGIN: bindings.text(process.env.KODAMA_UI_ORIGIN) }
        : {}),
    },
  }),
})
