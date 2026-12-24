import { browser } from '$app/env'
import { readInitial } from '#pages/workspace/index.js'
import type { PageLoad } from './$types'

export const load: PageLoad = async ({ parent }) => {
  if (browser) return {}
  const { registry } = await parent()
  return { initial: await readInitial(registry) }
}
