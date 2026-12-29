import * as v from 'valibot'
import { isRecord } from '../lib/record.ts'
import type { ChoicePrompt, ResolveDeferredCallRequest } from '../protocol.ts'

export const CHOICE_MIN_SELECTIONS = 1
export const CHOICE_MAX_SELECTIONS = 8

export const ChoicesSchema = v.pipe(
  v.array(
    v.strictObject({
      label: v.pipe(
        v.string(),
        v.maxLength(100),
        v.nonEmpty(),
        v.check((text) => !!text.trim()),
      ),
      detail: v.pipe(
        v.string(),
        v.maxLength(1000),
        v.nonEmpty(),
        v.check((text) => !!text.trim()),
      ),
    }),
  ),
  v.minLength(CHOICE_MIN_SELECTIONS),
  v.maxLength(CHOICE_MAX_SELECTIONS),
)

export function choicePrompt(
  tool: string,
  args: unknown,
  reason: string,
): ChoicePrompt | undefined {
  if (
    (tool !== 'send_outbox' && tool !== 'update_agent_config') ||
    !isRecord(args) ||
    args.choices === undefined
  )
    return
  const choices = v.parse(ChoicesSchema, args.choices)
  if (tool === 'update_agent_config') return { kind: 'instructions', question: reason, choices }
  if (
    typeof args.summary !== 'string' ||
    !args.summary.trim() ||
    args.artifactIds !== undefined ||
    args.urgency !== undefined
  )
    throw new TypeError('Questions require a summary and cannot include attachments or urgency')
  return {
    kind: 'question',
    question: [args.summary, args.details].filter(Boolean).join('\n\n'),
    choices,
    ...(args.pickOne === true && { pickOne: true as const }),
  }
}

export function selectionNote(prompt: ChoicePrompt | undefined, input: ResolveDeferredCallRequest) {
  const { selected } = input
  if (!prompt || input.decision === 'deny') {
    if (selected) throw new TypeError('Unexpected selection')
    return input.note
  }
  if (
    !selected?.length ||
    input.note !== undefined ||
    input.agentPermissions ||
    input.agentAvatar ||
    (input.scope && input.scope !== 'once') ||
    (prompt.pickOne && selected.length > 1) ||
    new Set(selected).size !== selected.length ||
    selected.some((index) => !prompt.choices[index])
  )
    throw new TypeError('Invalid selection')
  return JSON.stringify(selected.toSorted((a, b) => a - b))
}

export function readSelection(note: string | null, count: number): number[] {
  const indices = v.parse(
    v.pipe(
      v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(count - 1))),
      v.minLength(1),
      v.maxLength(count),
    ),
    JSON.parse(note ?? 'null'),
  )
  if (new Set(indices).size !== indices.length) throw new TypeError('Invalid selection')
  return indices
}
