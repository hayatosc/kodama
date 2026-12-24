import { browser } from '$app/env'
import { readRegistry } from '#pages/workspace/index.js'
import type { LayoutLoad } from './$types'

export const load: LayoutLoad = async ({ setHeaders }) => {
  if (browser) return {}
  setHeaders({ 'cache-control': 'private, no-store' })
  return { registry: await readRegistry() }
}
