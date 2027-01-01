import { bindings, defineConfig, defineWorker, exports, triggers } from 'cf/config'
import * as entrypoint from './src/entrypoints/worker.ts' with { type: 'cf-worker' }
import * as cliEntrypoint from './cli/worker.ts' with { type: 'cf-worker' }
import {
  MANAGEMENT_DATABASE,
  MEMORY_DATABASE,
  SETTINGS_MIGRATION_WORKFLOW,
} from './cli/deployment.ts'
import { createLocalToken } from './cli/token.ts'

const agentWorker = defineWorker({
  name: 'kodama-agents',
  entrypoint,
  compatibilityDate: '2026-12-07',
  // MCP requests must reject redirects before credentials can leave their bound endpoint.
  compatibilityFlags: ['global_fetch_strictly_public', 'fetch_redirect_error'],
  exports: {
    Agent: exports.durableObject({ storage: 'sqlite' }),
    SettingsMigration: exports.workflow({ name: SETTINGS_MIGRATION_WORKFLOW }),
  },
  // cf deploy forwards this deployment field via metadata; active objects otherwise lag by up to five minutes.
  unsafe: { metadata: { code_update_strategy: { mode: 'immediate' } } },
  triggers: [triggers.scheduled({ schedule: '17 3 * * *' })],
  workersDev: false,
  observability: { enabled: true },
})

export const agentConfig = defineWorker({
  ...agentWorker,
  env: {
    AGENTS: bindings.durableObject<typeof agentWorker, 'Agent'>({
      worker: agentWorker,
      exportName: 'Agent',
    }),
    MANAGEMENT_DB: bindings.d1({ name: MANAGEMENT_DATABASE }),
    MEMORY_DB: bindings.d1({ name: MEMORY_DATABASE }),
    ARCHIVE: bindings.r2({ name: 'kodama-archive' }),
    WORKER_VERSION: bindings.versionMetadata(),
    HARNESS_COMMIT: bindings.text(process.env.WORKERS_CI_COMMIT_SHA ?? ''),
    CODE_LOADER: bindings.workerLoader(),
    CREDENTIAL_KEK_V1: bindings.secret(),
    // Canonical UI origin for Web UI OAuth.
    KODAMA_UI_ORIGIN: bindings.text<string>('https://kodama.hayatosc.dev'),
    DEFAULT_MODEL_PROVIDER: bindings.text('openai'),
    DEFAULT_MODEL_ID: bindings.text('gpt-6-luna'),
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
      ...(mode === 'production' ? { REVIEW_STATUS: bindings.worker({ worker: 'kodama-ui' }) } : {}),
      CLI_TOKEN: bindings.text(mode === 'development' ? createLocalToken() : ''),
      ...(mode === 'development' && process.env.KODAMA_E2E_OPENAI_BASE_URL
        ? { OPENAI_BASE_URL: bindings.text(process.env.KODAMA_E2E_OPENAI_BASE_URL) }
        : {}),
      ...(mode === 'development' && process.env.KODAMA_E2E_KEK
        ? { CREDENTIAL_KEK_V1: bindings.text(process.env.KODAMA_E2E_KEK) }
        : {}),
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
