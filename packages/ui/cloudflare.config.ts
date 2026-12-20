import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'kodama-ui',
    compatibilityDate: '2026-12-07',
    workersDev: false,
    domains: ['kodama.hayatosc.dev'],
    observability: {
      enabled: true,
    },
    env: {
      ACCESS_TEAM_DOMAIN: bindings.text(process.env.ACCESS_TEAM_DOMAIN ?? ''),
      ACCESS_AUD: bindings.text(process.env.ACCESS_AUD ?? ''),
      AGENT_SERVICE: bindings.worker({
        worker: 'kodama-agents',
      }),
      ASSETS: bindings.assets(),
    },
  },
})
