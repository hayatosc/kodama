import type { CredentialStore } from '@earendil-works/pi-ai'
import type { Extension, Harness, Registry } from '@earendil-works/pi-durable'
import type { agentCredentialStore } from '../../credentials/store.ts'
import type { AgentEnv } from '../../../env.ts'
import type { ArtifactMetadata, ArtifactUpload } from '../../../protocol/artifacts.ts'
import type { AgentSettings } from '../../../protocol.ts'
import type { createCodeExecutor } from '../../capabilities/code/execute.ts'
import type { ContactAgent } from '../../capabilities/contact.ts'
import type { createWebState } from '../../capabilities/web/state.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import type { PermissionDeps } from '../approvals/permissions.ts'
import type { chatRecorder } from '../runtime/chat-archive.ts'
import type { Refusal } from '../runtime/guard.ts'

export interface PermissionWiringDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  recordChat: ReturnType<typeof chatRecorder>
  toolSettings: () => Promise<AgentSettings | undefined>
}

export interface AgentHarnessDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  refusal: Refusal
  credentials: CredentialStore
  scopedCredentials: ReturnType<typeof agentCredentialStore>['scoped']
  registry: Registry
  mcpExtension: Extension
  recordChat: ReturnType<typeof chatRecorder>
  web: ReturnType<typeof createWebState>
  executeCode: ReturnType<typeof createCodeExecutor>
  workingMemory: () => WorkingMemoryDeps
  toolSettings: () => Promise<AgentSettings | undefined>
  assertToolAllowed: () => void
  artifactWake: (at: number | undefined) => Promise<void>
  onArtifactCreated?: (upload: ArtifactUpload, file: ArtifactMetadata) => Promise<void>
  readWorkspaceArtifact?: (
    artifactId: string,
  ) => Promise<(ArtifactMetadata & { bytes: Uint8Array }) | undefined>
  contactTool: ContactAgent
  permissions: PermissionDeps
  workTools?: ReadonlySet<string>
  outboxQuestionOnly?: boolean
  onToolBlocked?: (toolName: string, reason: string) => void | Promise<void>
}
