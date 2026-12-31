import { REQUEST_CHARACTERS } from './quoted-request.ts'

export type RequestedOperation = 'reserve' | 'change' | 'cancel' | 'read' | 'manner' | 'restore'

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
  manner: [
    /(?:口調|話し方|しゃべり方|文体|言い方|言葉[づ遣]かい|言葉遣い|トーン|返事|返信|回答|答え方?|説明)(?:を|は|も|が|、|って)|敬語|タメ口|ため口|絵文字|\b(?:tone|style|emojis?)\b/iu,
    /して(?:$|[。、！!\s]|ほしい|おいて|くれ|ください|もら)|変え|直し|やめ|使わ|使って|減らし|増やし|make|change|stop|use/iu,
  ],
  restore: [/戻し|戻す|取り?消|undo|revert|restore/iu],
  read: [/話|会話|やり取り|やりとり|履歴|相談|conversation|chat|talk/iu],
}
const MANNER_CHARACTERS = 300

/** Whether the lines are short enough to be how an agent talks, and not a new task for it. */
export function describesManner(lines: readonly string[]): boolean {
  return lines.reduce((total, line) => total + line.length, 0) <= MANNER_CHARACTERS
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

const NEW_AGENT = [
  /(?:エージェント|アシスタント|ボット|担当|係|(?:担当|係)の(?:子|人|鳥))(?:[をもが、\s]|$)?[^のをがはにで、。！!？?\n]{0,10}(?:(?:作|つく)って(?:$|[。、！!\s]|ほしい|欲しい|おいて|くれ|ください|もらえ)|(?:作|つく)りたい(?:$|[。、！!\sで])|(?:作成|用意|追加)(?:$|[。、！!\s]|して(?:$|[。、！!\s]|ほしい|欲しい|おいて|くれ|ください|もらえ))|増やして(?:$|[。、！!\s]|ほしい|欲しい|おいて|くれ|ください|もらえ))/u,
  /\b(?:create|make|add|set up|build)\s+(?:me\s+|us\s+)?(?:an?|another|new|two|three|\d+)\s+(?:(?!(?:of|for|about|from|with|to|that|what|which)\b)[\w-]+\s+){0,4}(?:agent|assistant|bot)s?\b(?!\s+(?:\w+\s+)?(?:config|settings|file|list|table|document|report|guide|logo|icon|name)s?\b)/iu,
]
const NOT_NOW =
  /方法|作り方|前に|まだ|(?:作|つく)(?:らな|る前|ってはいけ|ってほしくな)|しないで|せずに|\b(?:how|not|never|without|before)\b|n['’]t\b/iu

/** Whether a short message by itself asks for a new agent, and for set times if it gets any. */
export function asksForNewAgent(message: string, reserves: boolean): boolean {
  return (
    message.length <= REQUEST_CHARACTERS &&
    NEW_AGENT.some((pattern) => pattern.test(message)) &&
    !NOT_NOW.test(message) &&
    (!reserves || TIME.test(message))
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
  'create_agent',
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
