import type { OfficePreview } from '@kodama/agents/protocol'

export { default as ArtifactDialog } from './ArtifactDialog.svelte'
export type LoadArtifact = (request: {
  agentId: string
  artifactId: string
}) => Promise<Uint8Array | null>
export { default as ArtifactPreview } from './ArtifactPreview.svelte'
export type PreviewOffice = (request: {
  agentId: string
  artifactId: string
}) => Promise<OfficePreview | null>
