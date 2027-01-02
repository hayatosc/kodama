import type { CredentialMetadata } from '../../protocol.ts'

export const DEVICE_CHECK = 'device'

export interface PiLoginOptions {
  clientId?: string
  clientSecret?: string
  enterpriseDomain?: string
  gateway?: string
  expectedCredentialId?: string | null
}

export interface PromptView {
  type: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: { id: string; label: string }[]
}

export interface SessionView {
  provider: string
  mode: 'redirect' | 'device' | 'prompt'
  authorizationUrl: string
  userCode?: string
  progress?: string
  prompt?: PromptView
  expiresAt: number
  credential?: CredentialMetadata
  error?: string
}

export interface StartInput {
  provider: string
  requestId: string
  installId: string
  expectedCredentialId: string | null
  clientId?: string
  clientSecret?: string
  gateway?: string
}
