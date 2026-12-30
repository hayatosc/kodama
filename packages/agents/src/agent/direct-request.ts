import { REQUEST_CHARACTERS } from './quoted-request.ts'

export type RequestedOperation = 'reserve' | 'change' | 'cancel' | 'read'

export interface NamedRequest {
  operation: RequestedOperation
  /** The agent the operation is for. */
  named: string
  /** The names of all other agents, one of which may contain the first. */
  otherNames: readonly string[]
}

const TIME =
  /毎(?:日|朝|晩|夜|週|月|年|時|回|平日)|平日|[0-9０-９一二三四五六七八九十]\s*(?:時|分|日)|(?:月|火|水|木|金|土|日)曜|定期|ごとに|おきに|every|daily|weekly|hourly/iu
const RESERVE =
  /予約|スケジュール|リマインド|してもら|させ|お願い|して(?:$|[。、！!\s]|ほしい|おいて|くれ|ください)|schedule|remind/iu
const RESERVATION =
  /予約|スケジュール|リマインド|定期|毎(?:日|朝|晩|夜|週|月|年|時|平日)|schedule|reservation|reminder/iu
const ASKED_FOR: Record<RequestedOperation, readonly RegExp[]> = {
  reserve: [TIME, RESERVE],
  change: [RESERVATION, /変え|変更|ずら|直し|早め|遅[くら]|にして|move|change/iu],
  cancel: [
    RESERVATION,
    /やめ|止め|とめ|取り?消|キャンセル|消し|削除|解除|いらない|不要|cancel|remove|stop/iu,
  ],
  read: [/話|会話|やり取り|やりとり|履歴|相談|conversation|chat|talk/iu],
}
const PART_OF_A_WORD = /[\p{Script=Han}\p{Script=Katakana}ー\p{Script=Latin}\p{N}_-]$/u
const REFERENCE = /^(?:さん|くん|ちゃん)?(?:$|[のにへはもをがとって、,。:：」』”"\s]|から|’s|'s)/u

function refersTo(message: string, { named, otherNames }: NamedRequest): boolean {
  const longer = otherNames.filter((name) => name !== named && name.includes(named))
  const parts = longer
    .toSorted((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replaceAll(name, ' '), message)
    .split(named)
  return parts
    .slice(0, -1)
    .some(
      (before, index) =>
        !PART_OF_A_WORD.test(before) && REFERENCE.test(parts.slice(index + 1).join(named)),
    )
}

/** Whether a short message by itself asks for the operation on the agent it names. */
export function asksDirectly(message: string, request: NamedRequest): boolean {
  return (
    message.length <= REQUEST_CHARACTERS &&
    ASKED_FOR[request.operation].every((pattern) => pattern.test(message)) &&
    refersTo(message, request)
  )
}

export function asksToDiscard(message: string): boolean {
  return (
    message.length <= REQUEST_CHARACTERS &&
    /消し|消す|消去|削除|捨て|いらない|不要|delete|remove|discard/iu.test(message)
  )
}

/** Tools whose results hold no text from outside the workspace settings of the operator. */
const OWN_RESULTS = new Set([
  'current_time',
  'discover_agents',
  'inspect_agent',
  'list_scheduled_tasks',
  'schedule_task',
  'update_scheduled_task',
  'cancel_scheduled_task',
  'manage_agent_schedule',
  'remember',
])

export function readOutsideText(toolNames: readonly string[]): boolean {
  return toolNames.some((name) => !OWN_RESULTS.has(name))
}
