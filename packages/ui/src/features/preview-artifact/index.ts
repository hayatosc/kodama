import type { OfficePreview } from '@kodama/agents/protocol'

export { default as ArtifactDialog } from './ArtifactDialog.svelte'
export type LoadArtifact = (request: {
  agentId: string
  artifactId: string
}) => Promise<Uint8Array | null>
export { default as ArtifactPreview } from './ArtifactPreview.svelte'
export { documentLimit, documentText, isOfficeDocument } from './document.js'
export { default as PreviewControls } from './PreviewControls.svelte'
export type PreviewOffice = (request: {
  agentId: string
  artifactId: string
}) => Promise<OfficePreview | null>
