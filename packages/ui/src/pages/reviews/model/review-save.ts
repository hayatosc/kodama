import type { ReviewSettings } from '@kodama/agents/protocol'

export type ReviewSaveState = {
  saving: boolean
  failure?: { settings: ReviewSettings; message: string }
}
