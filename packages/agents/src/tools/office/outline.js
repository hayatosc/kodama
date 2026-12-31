import { attribute, tokens } from './xml.js'

const KANJI = Array.from('〇一二三四五六七八九')
const ROMAN = [
  ['m', 1000],
  ['cm', 900],
  ['d', 500],
  ['cd', 400],
  ['c', 100],
  ['xc', 90],
  ['l', 50],
  ['xl', 40],
  ['x', 10],
  ['ix', 9],
  ['v', 5],
  ['iv', 4],
  ['i', 1],
]
const AIUEO =
  'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン'
const IROHA =
  'イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス'
const HALF = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ'
const CIRCLED_DIGITS = 20

const alphabet = (value) =>
  String.fromCodePoint(97 + ((value - 1) % 26)).repeat(Math.floor((value - 1) / 26) + 1)
const wide = (text) =>
  text.replaceAll(/[!-~]/g, (char) => String.fromCodePoint(char.codePointAt(0) + 0xfee0))
const narrow = (letters) => Array.from(letters, (one) => HALF[AIUEO.indexOf(one)] ?? one)
const from = (letters) => (value) => letters[(value - 1) % letters.length]

function roman(value) {
  let rest = value
  let text = ''
  for (const [letters, worth] of ROMAN)
    while (rest >= worth) {
      text += letters
      rest -= worth
    }
  return text
}

function kanji(value) {
  if (value > 99) return Array.from(String(value), (digit) => KANJI[Number(digit)]).join('')
  const tens = Math.floor(value / 10)
  const units = value % 10
  return `${tens > 1 ? KANJI[tens] : ''}${tens ? '十' : ''}${units || !tens ? KANJI[units] : ''}`
}

const NUMBERS = {
  decimalZero: (value) => String(value).padStart(2, '0'),
  decimalFullWidth: (value) => wide(String(value)),
  decimalFullWidth2: (value) => wide(String(value)),
  decimalEnclosedCircle: (value) =>
    value > 0 && value <= CIRCLED_DIGITS ? String.fromCodePoint(0x245f + value) : String(value),
  lowerLetter: alphabet,
  upperLetter: (value) => alphabet(value).toUpperCase(),
  lowerRoman: roman,
  upperRoman: (value) => roman(value).toUpperCase(),
  aiueo: from(narrow(AIUEO)),
  aiueoFullWidth: from(AIUEO),
  iroha: from(narrow(IROHA)),
  irohaFullWidth: from(IROHA),
  japaneseCounting: kanji,
  japaneseDigitalTenThousand: kanji,
  ideographDigital: kanji,
}
const written = (value, format) =>
  Object.hasOwn(NUMBERS, format) && value > 0 ? NUMBERS[format](value) : String(value)

const WIDE = { '(': '（', ')': '）', '.': '．', ',': '，', '-': '－' }

/** How a person may type a number of this format. */
function typedNumber(format = 'decimal') {
  if (/letter/i.test(format)) return '[a-zA-Zａ-ｚＡ-Ｚ]{1,2}'
  if (/roman/i.test(format)) return '[ivxlcIVXLCⅰ-ⅻⅠ-Ⅻ]+'
  if (/^(?:aiueo|iroha)/.test(format)) return '[ァ-ヶｦ-ﾝ]'
  if (/circle/i.test(format)) return '[①-⑳]'
  if (NUMBERS[format] === kanji) return '[〇一二三四五六七八九十百]+'
  return '[\\d０-９]{1,3}'
}

function levels(xml) {
  const abstracts = new Map()
  const lists = new Map()
  let abstract
  let list
  let level
  for (const token of tokens(xml)) {
    if (!token.open) {
      if (token.name === 'lvl') level = undefined
      continue
    }
    const value = attribute(token.attributes, 'w:val')
    if (token.name === 'abstractNum') {
      abstract = []
      list = undefined
      abstracts.set(attribute(token.attributes, 'w:abstractNumId'), abstract)
    } else if (token.name === 'num') {
      list = { starts: new Map() }
      lists.set(attribute(token.attributes, 'w:numId'), list)
    } else if (list) {
      if (token.name === 'abstractNumId') list.abstract = value
      else if (token.name === 'lvlOverride')
        list.level = Number(attribute(token.attributes, 'w:ilvl'))
      else if (token.name === 'startOverride') list.starts.set(list.level, Number(value))
    } else if (abstract && token.name === 'lvl') {
      level = { start: 1, format: 'decimal', text: '' }
      abstract[Number(attribute(token.attributes, 'w:ilvl'))] = level
    } else if (level) {
      if (token.name === 'start') level.start = Number(value)
      else if (token.name === 'numFmt') level.format = value
      else if (token.name === 'lvlText') level.text = value ?? ''
      else if (token.name === 'pStyle') level.style = value
    }
  }
  return { abstracts, lists }
}

function paragraphStyles(xml) {
  const styles = new Map()
  let style
  for (const token of tokens(xml)) {
    if (!token.open) continue
    const value = attribute(token.attributes, 'w:val')
    if (token.name === 'style') {
      style = {}
      styles.set(attribute(token.attributes, 'w:styleId'), style)
    } else if (!style) continue
    else if (token.name === 'name') {
      const [, level] = /^heading (\d)$/i.exec(value ?? '') ?? []
      if (level || /^title$/i.test(value ?? '')) style.heading = Number(level ?? 1)
    } else if (token.name === 'basedOn') style.parent = value
    else if (token.name === 'outlineLvl' && Number(value) < 9) style.heading ??= Number(value) + 1
    else if (token.name === 'numId') style.numId = value
    else if (token.name === 'ilvl') style.ilvl = value
  }
  return styles
}

/** What Word shows beside the paragraphs: their heading levels, and the numbers of their lists. */
export function outlineOf(files) {
  const { abstracts, lists } = levels(files.read('word/numbering.xml'))
  const styles = paragraphStyles(files.read('word/styles.xml'))

  function inherited(styleId, name) {
    const seen = new Set()
    for (let id = styleId; styles.has(id) && !seen.has(id); id = styles.get(id).parent) {
      seen.add(id)
      if (styles.get(id)[name] !== undefined) return styles.get(id)[name]
    }
    return undefined
  }

  function levelOf(look) {
    const numId = look.numId ?? inherited(look.pStyle, 'numId')
    const list = lists.get(numId)
    const levels = abstracts.get(list?.abstract)
    if (!levels) return undefined
    const linked = levels.findIndex((level) => level?.style && level.style === look.pStyle)
    const depth = Number(look.ilvl ?? inherited(look.pStyle, 'ilvl') ?? Math.max(0, linked))
    return levels[depth] && { numId, list, levels, depth }
  }

  /** Counts the paragraphs of a document, which must be asked for in their order. */
  function counter() {
    const counts = new Map()
    const begun = new Set()
    const numberOf = ({ numId, list, levels, depth }) => {
      const level = levels[depth]
      if (level.format === 'bullet') return { depth, label: '•', bullet: true }
      const count = counts.get(list.abstract) ?? []
      counts.set(list.abstract, count)
      const restart = begun.has(`${numId}/${depth}`) ? undefined : list.starts.get(depth)
      begun.add(`${numId}/${depth}`)
      count[depth] = restart ?? (count[depth] === undefined ? level.start : count[depth] + 1)
      count.length = depth + 1
      const label = level.text.replaceAll(/%(\d)/g, (_, digit) => {
        const at = Number(digit) - 1
        return written(count[at] ?? levels[at]?.start ?? 1, levels[at]?.format)
      })
      return { depth, label: level.format === 'none' ? '' : label.trim(), bullet: false }
    }
    return (look) => {
      const own = look.outlineLvl === undefined ? undefined : Number(look.outlineLvl) + 1
      const heading = own === undefined ? inherited(look.pStyle, 'heading') : own
      const found = levelOf(look)
      return {
        heading: heading && heading < 10 ? heading : undefined,
        ...(found ? numberOf(found) : { depth: 0, label: '', bullet: false }),
      }
    }
  }

  /** Takes a typed number off a text that gets the same kind of number from Word. */
  function untyped(look, text) {
    const { levels, depth } = levelOf(look) ?? {}
    const label = levels?.[depth].text.normalize('NFKC').trim()
    if (!label || !/%\d/.test(label) || levels[depth].format === 'bullet') return text
    const typed = label
      .split(/(%\d)/)
      .map((part) => {
        const [, digit] = /^%(\d)$/.exec(part) ?? []
        if (digit) return typedNumber(levels[Number(digit) - 1]?.format)
        return part.replaceAll(/[^\p{L}\p{N}\s]/gu, (sign) => `[\\${sign}${WIDE[sign] ?? ''}]`)
      })
      .join('')
    const end = /%\d$/.test(label) ? '\\s+' : /[.,-]$/.test(label) ? '(?!\\d)\\s*' : '\\s*'
    return text.replace(new RegExp(`^\\s*${typed}${end}(?=\\S)`, 'u'), '')
  }

  return { counter, untyped }
}
