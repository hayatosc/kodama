import { resultObject, type AgentLive } from './transcript.js'

export const MAX_TRACKED_FILES = 50

export interface DeletedFile {
  artifactId: string
  /** Absent when there was no file to delete. */
  filename?: string
}

/** The files the agent deleted, by the key of the step that deleted each of them last. */
export function deletedFiles(live: Pick<AgentLive, 'items' | 'tools'>): Map<string, DeletedFile> {
  const steps = new Map<string, DeletedFile>()
  const seen = new Set<string>()
  for (const item of live.items.toReversed()) {
    if (item.kind !== 'tool' || item.name !== 'delete_artifact') continue
    const progress = live.tools[item.key]
    const { artifactId } = item.args
    if (progress?.state !== 'done' || typeof artifactId !== 'string' || seen.has(artifactId))
      continue
    const result = resultObject(progress.result)
    if (result?.deleted !== true) continue
    seen.add(artifactId)
    steps.set(item.key, {
      artifactId,
      ...(typeof result.filename === 'string' && { filename: result.filename }),
    })
  }
  return steps
}

/** Changes whenever the agent has deleted or restored a file. */
export function lastFileStep(live: Pick<AgentLive, 'items' | 'tools'>): string {
  return (
    live.items.findLast(
      (item) =>
        item.kind === 'tool' &&
        item.name === 'delete_artifact' &&
        live.tools[item.key]?.state === 'done',
    )?.key ?? ''
  )
}
