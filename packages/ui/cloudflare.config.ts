/// <reference types="node" />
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
      REVIEWER_WORKFLOW_SHA: bindings.text(process.env.REVIEWER_WORKFLOW_SHA ?? ''),
      REVIEWER_REPOSITORY_IDS: bindings.text(process.env.REVIEWER_REPOSITORY_IDS ?? ''),
      REVIEWER_GITHUB_APP_ID: bindings.text(process.env.REVIEWER_GITHUB_APP_ID ?? ''),
      // Declaring a secret makes it required at deploy time, even for non-review deployments.
      ...(process.env.REVIEWER_REPOSITORY_IDS && process.env.REVIEWER_GITHUB_APP_ID
        ? { REVIEWER_GITHUB_APP_PRIVATE_KEY: bindings.secret() }
        : {}),
      AGENT_SERVICE: bindings.worker({
        worker: 'kodama-agents',
      }),
      ASSETS: bindings.assets(),
    },
  },
})
