import { command, query } from '$app/server'
import * as v from 'valibot'
import { AgentId, attempt, RequestId, WorkspaceId, service } from './remote-common.js'

export const workspaceFiles = query(
  v.object({ workspaceId: WorkspaceId, before: v.optional(v.pipe(v.string(), v.minLength(1))) }),
  async ({ workspaceId, before }) =>
    attempt(() =>
      service().listWorkspaceFiles(workspaceId, before === undefined ? {} : { before }),
    ),
)

export const workspaceWorkFiles = query(
  v.object({
    workspaceId: WorkspaceId,
    workId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  }),
  async ({ workspaceId, workId }) =>
    attempt(() => service().listWorkspaceWorkFiles(workspaceId, workId)),
)

export const uploadWorkspaceFile = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    filename: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(255)),
    mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    bytes: v.pipe(
      v.instance(Uint8Array),
      v.check((bytes) => bytes.byteLength <= 10 * 1024 * 1024),
    ),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().uploadWorkspaceFile(workspaceId, request)),
)

export const workspaceFile = query(
  v.object({ workspaceId: WorkspaceId, fileId: v.pipe(v.string(), v.minLength(1)) }),
  async ({ workspaceId, fileId }) => attempt(() => service().workspaceFile(workspaceId, fileId)),
)

export const downloadWorkspaceFile = command(
  v.object({ workspaceId: WorkspaceId, fileId: v.pipe(v.string(), v.minLength(1)) }),
  async ({ workspaceId, fileId }) => {
    try {
      return (await service().downloadWorkspaceFile(workspaceId, fileId)).bytes
    } catch (failure) {
      if (failure instanceof Error && failure.message.includes('workspace_file_unavailable'))
        return null
      throw failure
    }
  },
)

export const deleteWorkspaceFile = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    fileId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().deleteWorkspaceFile(workspaceId, request)),
)

export const importWorkspaceDmArtifact = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    agentId: AgentId,
    artifactId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().importWorkspaceDmArtifact(workspaceId, request)),
)

export const agentArtifacts = query(
  v.object({ agentId: AgentId, cursor: v.optional(v.string()) }),
  async ({ agentId, cursor }) =>
    attempt(() => service().listArtifacts(agentId, cursor === undefined ? {} : { cursor })),
)
