import { error } from '@sveltejs/kit'
import type { PageLoad } from '../../../(app)/workspaces/[workspaceId]/$types.ts'

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

export const load: PageLoad = ({ params }) => {
  if (!WORKSPACE_ID.test(params.workspaceId)) error(404, 'ワークスペースが見つかりません')
  return { workspaceId: params.workspaceId }
}
