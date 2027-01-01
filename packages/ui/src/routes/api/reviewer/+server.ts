import { agentService, reviewerConfig } from '#shared/server/agent-service.server.js'
import { appAccess, mergeHead, verifyRunner } from '#shared/server/reviewer-auth.js'
import { github } from '#shared/server/reviewer-github.js'
import { handleReview, reportTimeout } from './handle.js'
import type { RequestHandler } from './$types'

export const POST: RequestHandler = async ({ request }) => {
  const config = reviewerConfig()
  if (request.url === 'https://review-timeout.internal/api/reviewer')
    return reportTimeout(request, agentService(), async (run) =>
      github({ ...run, ...(await appAccess(run, config)) }),
    )
  return handleReview(request, agentService(), {
    verify: (token) => verifyRunner(token, config),
    connect: async (runner) => {
      const access = await appAccess(runner, config)
      return {
        api: github({
          repository: runner.repository,
          number: runner.number,
          runId: runner.runId,
          ...access,
        }),
        head: () => mergeHead(runner, access.token),
      }
    },
  })
}
