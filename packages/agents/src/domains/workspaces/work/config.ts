import * as v from 'valibot'
import type { AgentSettings } from '../../../protocol.ts'
import { WORK_ALLOWED_TOOLS } from '../../../protocol/tool-policy.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import { workingExtensionTools } from '../../agent/runtime/tool-permissions.ts'

export interface WorkExecutionSettings {
  allowedTools: ReadonlySet<string>
  settings: AgentSettings
}

export function workExecutionSettings(
  settings: AgentSettings,
  allowedTools?: readonly string[],
): WorkExecutionSettings {
  const allowed = allowedTools === undefined ? WORK_ALLOWED_TOOLS : new Set(allowedTools)
  const tools = settings.tools.filter((tool) => allowed.has(tool))
  const toolPolicy = Object.fromEntries(
    Object.entries(settings.toolPolicy ?? {}).filter(
      ([tool]) => allowed.has(tool) || workingExtensionTools.has(tool),
    ),
  )
  for (const tool of workingExtensionTools) {
    if (!allowed.has(tool)) toolPolicy[tool] = 'deny'
  }
  return { allowedTools: allowed, settings: { ...settings, tools, toolPolicy, mcp: [] } }
}

export function sameWorkSettings(
  applied: AgentSettings | undefined,
  target: AgentSettings,
): boolean {
  return applied !== undefined && stableArgsJson(applied) === stableArgsJson(target)
}

export interface SavedWorkInput {
  content: string
  mode: 'followUp' | 'steer'
  data: Record<string, string | number | boolean>
}

const SavedWorkInputSchema = v.object({
  requestId: v.string(),
  content: v.string(),
  mode: v.picklist(['followUp', 'steer']),
  data: v.record(v.string(), v.union([v.string(), v.number(), v.boolean()])),
})

export function parseSavedWorkInput(
  raw: string | undefined,
  requestId: string,
): SavedWorkInput | undefined {
  if (raw === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  const result = v.safeParse(SavedWorkInputSchema, parsed)
  if (!result.success || result.output.requestId !== requestId) return undefined
  return {
    content: result.output.content,
    mode: result.output.mode,
    data: result.output.data,
  }
}
