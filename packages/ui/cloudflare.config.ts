import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'kodama-ui',
    compatibilityDate: '2026-12-07',
    workersDev: false,
    observability: {
      enabled: true,
    },
    env: {
      ACCESS_TEAM_DOMAIN: bindings.text(''),
      ACCESS_AUD: bindings.text(''),
      AGENT_SERVICE: bindings.worker({
        worker: 'kodama-agents',
      }),
      ASSETS: bindings.assets(),
    },
  },
})
