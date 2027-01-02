export const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024
export const MAX_CODE_OUTPUT_FILES = 4

export interface ArtifactMetadata {
  artifactId: string
  filename: string
  mediaType: string
  size: number
  createdAt: number
  expiresAt: number
}

export interface ArtifactUpload {
  filename: string
  mediaType: string
  bytes: Uint8Array
}
