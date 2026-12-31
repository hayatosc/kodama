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
      REVIEWER_REPOSITORY_IDS: bindings.text(process.env.REVIEWER_REPOSITORY_IDS ?? ''),
      REVIEWER_GITHUB_APP_ID: bindings.text(process.env.REVIEWER_GITHUB_APP_ID ?? ''),
      // The Worker requires PKCS#8 PEM. Convert GitHub's PKCS#1 download with openssl pkcs8 -topk8 -nocrypt before provisioning.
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
