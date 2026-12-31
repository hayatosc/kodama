// A pasted document may hold the same form; the operator's own request is short.
export const REQUEST_CHARACTERS = 500

const DESTINATION =
  /^(?<name>[^、。\n]+?)(?:さん)?(?:エージェント)?(?:への?指示|の指示)?(?:に|へ)[はも]?、?\s*$/u
const SAME_AGENT = /^\s*(?:と|、|や|・|および)?\s*$/u
const NEXT_AGENT = /^(?:と|を)?[、。\s]+/u
const ADD_REQUEST =
  /^\s*(?:の(?:[2-9２-９二三四五]つ|両方))?(?:(?:という|って)(?:指示|ルール|決まり|一文|文)?)?[をもと]?\s*(?:指示に)?(?:(?:(?:書き|付け)?足し|追加し|(?:付け)?加え|入れ)(?:て|といて|ておいて)(?:ください|下さい|ほしい|ね|(?:くれる|くれますか|もらえる|もらえますか)[?？]?)?|追加(?:で|(?:を)?お願いします)?)[。！!\s]*$/u
const NEGATION = /ない|無し|なし|せず|ずに|消|削除|除|外し|やめ|止め/u

interface Quote {
  before: string
  text: string
}

function outerQuotes(message: string): { quotes: Quote[]; rest: string } | undefined {
  const quotes: Quote[] = []
  let depth = 0
  let from = 0
  let before = ''
  for (const [index, character] of [...message.matchAll(/[「」]/gu)].map(
    (match) => [match.index, match[0]] as const,
  )) {
    if (character === '「') {
      if (depth === 0) {
        before = message.slice(from, index)
        from = index + 1
      }
      depth++
      continue
    }
    if (depth === 0) return undefined
    depth--
    if (depth > 0) continue
    quotes.push({ before, text: message.slice(from, index) })
    from = index + 1
  }
  return depth === 0 ? { quotes, rest: message.slice(from) } : undefined
}

/** The lines a message like 「批評に「…」と「…」を足して」 adds to each agent, or undefined for any other message. */
export function quotedAdditions(message: string): Map<string, string[]> | undefined {
  if (message.length > REQUEST_CHARACTERS) return undefined
  const parsed = outerQuotes(message.trim())
  if (!parsed || !ADD_REQUEST.test(parsed.rest)) return undefined
  const additions = new Map<string, string[]>()
  let lines: string[] | undefined
  for (const { before, text } of parsed.quotes) {
    if (!lines || !SAME_AGENT.test(before)) {
      if (NEGATION.test(before) || (lines && !NEXT_AGENT.test(before))) return undefined
      const name = DESTINATION.exec(
        lines ? before.replace(NEXT_AGENT, '') : before,
      )?.groups?.name?.trim()
      if (name === undefined) return undefined
      lines = additions.get(name) ?? []
      additions.set(name, lines)
    }
    lines.push(withoutFullStop(text))
  }
  return additions
}

export function withoutFullStop(line: string): string {
  return line.trim().replace(/。$/u, '')
}
