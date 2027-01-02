import { fn } from 'storybook/test'
import { emptyLive } from '#widgets/chat-transcript/index.js'

const settings = {
  schemaVersion: 1 as const,
  model: { provider: 'meta', modelId: 'muse-ember-1.1' },
  systemPrompt: '',
  thinkingLevel: 'medium' as const,
  tools: [],
  sharedSpaces: ['global'],
  memoryPolicy: { extract: true, remember: true },
}
const config = {
  version: 1,
  settings,
  source: 'operator' as const,
  createdAt: 1,
}

export const agentVersions = fn(() => ({
  current: { desiredVersion: 1, appliedVersion: 1 },
  refresh: fn(async () => undefined),
}))
export const agentDetails = fn(() => ({
  current: { config, mcpServers: [] },
  refresh: fn(async () => undefined),
}))
export const openingTranscript = fn(() => ({
  current: { live: { ...emptyLive(), loaded: true }, prose: {} },
  refresh: fn(async () => undefined),
}))
export const earlierHistory = fn(async () => ({ entries: [], nextBefore: undefined }))
export const memoryReports = fn(() => ({
  current: [],
  refresh: fn(async () => undefined),
}))
export const agentOperations = fn(() => ({
  current: { tasks: [], notifications: [], memories: [], moreMemories: false },
  refresh: fn(async () => undefined),
}))
export const readNotifications = fn(async () => undefined)
export const agentApprovals = fn(() => ({
  current: { calls: [], decisions: [] },
  refresh: fn(async () => undefined),
}))
export const downloadArtifact = fn(async () => null)
export const uploadAttachment = fn(async ({ filename }: { filename: string }) => ({
  artifactId: 'artifact-story-1',
  filename,
  size: 1,
}))
export const sendInput = fn(async () => undefined)
export const wasWithdrawn = fn(async () => false)
export const cancelRun = fn(async () => undefined)
export const resolveApproval = fn(async ({ approvalId }: { approvalId: string }) => ({
  approvalId,
  state: 'approved' as const,
}))
export const saveSettings = fn(async () => ({
  version: 2,
  apply: { state: 'applied' as const, appliedVersion: 2 },
}))
