export const columnNumber = (letters) =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0)
export const columnLetters = (number) =>
  number === 0
    ? ''
    : columnLetters(Math.floor((number - 1) / 26)) + String.fromCharCode(65 + ((number - 1) % 26))
export const quoteSheet = (name) => `'${name.replaceAll("'", "''")}'!`

const SHEET = String.raw`(?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?`
const CELL = String.raw`\$?[A-Z]{1,3}\$?\d{1,7}`
const REFERENCE = String.raw`(?<![\p{L}\p{N}_.$!\]])(${SHEET})(${CELL}(?::${CELL})?|\$?\d{1,7}:\$?\d{1,7}|\$?[A-Z]{1,3}:\$?[A-Z]{1,3})(?![\p{L}\p{N}_.(!])`
const REFERENCES = new RegExp(`"(?:[^"]|"")*"|${REFERENCE}`, 'gu')

const sheetName = (prefix) =>
  prefix.startsWith("'") ? prefix.slice(1, -2).replaceAll("''", "'") : prefix.slice(0, -1)

function parseEnd(text) {
  const [, fixedColumn, column, fixedRow, row] = /^(\$?)([A-Z]*)(\$?)(\d*)$/.exec(text)
  return {
    column: column ? columnNumber(column) : undefined,
    row: row ? Number(row) : undefined,
    fixedColumn: fixedColumn !== '' && column !== '',
    fixedRow: fixedRow !== '' || (column === '' && fixedColumn !== ''),
  }
}
const writeEnd = ({ column, row, fixedColumn, fixedRow }) =>
  `${column ? `${fixedColumn ? '$' : ''}${columnLetters(column)}` : ''}${row ? `${fixedRow ? '$' : ''}${row}` : ''}`

/** Replaces the ends of each reference; undefined ends make it #REF!. */
function mapReferences(formula, change) {
  return formula.replace(REFERENCES, (whole, prefix, reference) => {
    if (reference === undefined) return whole
    const ends = change(reference.split(':').map(parseEnd), prefix ? sheetName(prefix) : undefined)
    return ends === undefined ? `${prefix}#REF!` : prefix + ends.map(writeEnd).join(':')
  })
}

/** Like a spreadsheet program, a range that ends at the row before the new ones takes them in. */
export const inserted = (axis, after, count) => ({
  axis,
  map: (from, to, grow) => [
    from > after ? from + count : from,
    to > after || (grow && to === after && to > from) ? to + count : to,
  ],
})
export const deleted = (axis, at) => ({
  axis,
  map: (from, to) =>
    from === at && to === at ? undefined : [from > at ? from - 1 : from, to >= at ? to - 1 : to],
})

function moveEnds(ends, { axis, map }, grow) {
  const [first, last = first] = ends
  if (first[axis] === undefined) return ends
  const other = axis === 'row' ? 'column' : 'row'
  const moved = map(first[axis], last[axis], grow && first[other] !== undefined)
  return moved && ends.map((end, i) => ({ ...end, [axis]: moved[i] }))
}

export const moveRange = (range, move, grow = true) =>
  moveEnds(range.split(':').map(parseEnd), move, grow)?.map(writeEnd).join(':')

export const moveFormula = (formula, home, sheet, move) =>
  mapReferences(formula, (ends, name = home) =>
    name === sheet ? moveEnds(ends, move, true) : ends,
  )

export function shiftFormula(formula, rows, columns) {
  return mapReferences(formula, (ends) => {
    const shifted = ends.map((end) => ({
      ...end,
      ...(end.row && !end.fixedRow && { row: end.row + rows }),
      ...(end.column && !end.fixedColumn && { column: end.column + columns }),
    }))
    return shifted.some(({ row, column }) => row < 1 || column < 1) ? undefined : shifted
  })
}

export const renameInFormula = (formula, from, to) =>
  formula.replace(REFERENCES, (whole, prefix, reference) =>
    prefix && sheetName(prefix) === from ? quoteSheet(to) + reference : whole,
  )

class FormulaError extends Error {}
const TOKEN = new RegExp(
  `\\s*(?:(?<number>\\d+(?:\\.\\d*)?(?:E[+-]?\\d+)?(?![:\\p{L}\\p{N}])|\\.\\d+)|"(?<text>(?:[^"]|"")*)"|(?<call>[A-Z][A-Z0-9.]*)\\(|(?<bool>TRUE|FALSE)(?![\\p{L}\\p{N}(!])|${REFERENCE.replace(`(${SHEET})(`, `(?<sheet>${SHEET})(?<ref>`)}|(?<op><=|>=|<>|[-+*/^&=<>%(),]))`,
  'uy',
)
const MAX_RANGE = 200_000

function tokens(formula) {
  const found = []
  TOKEN.lastIndex = 0
  const end = formula.trimEnd().length
  while (TOKEN.lastIndex < end) {
    const match = TOKEN.exec(formula)
    if (!match) throw new Error('unsupported')
    found.push(match.groups)
  }
  return found
}

const single = (value) => {
  if (!Array.isArray(value)) return value
  if (value.length !== 1) throw new Error('unsupported')
  return value[0]
}
function number(value) {
  const one = single(value)
  if (one === undefined || one === '') return 0
  const result = Number(one)
  if (Number.isNaN(result)) throw new FormulaError()
  return result
}
const flat = (args) => args.flat()
/** Text and blanks inside a range do not count, as in a spreadsheet program. */
const numbers = (args) => flat(args).filter((value) => typeof value === 'number')
const sum = (values) => values.reduce((total, value) => total + value, 0)
const list = (value) => (Array.isArray(value) ? value : [value])
const rounded = (round) => (value, digits) => {
  const scale = 10 ** number(digits)
  const amount = number(value)
  return (Math.sign(amount) * round(Number((Math.abs(amount) * scale).toPrecision(15)))) / scale
}
function compare(left, right) {
  const [a, b] = [single(left), single(right)]
  if (a === undefined || b === undefined) {
    const known = a ?? b
    const blank = typeof known === 'string' ? '' : 0
    return compare(a ?? blank, b ?? blank)
  }
  if (typeof a !== typeof b) {
    const rank = { number: 0, string: 1, boolean: 2 }
    return rank[typeof a] - rank[typeof b]
  }
  const [x, y] = typeof a === 'string' ? [a.toLowerCase(), b.toLowerCase()] : [a, b]
  return x < y ? -1 : x > y ? 1 : 0
}
const COMPARISONS = {
  '=': (order) => order === 0,
  '<>': (order) => order !== 0,
  '<': (order) => order < 0,
  '>': (order) => order > 0,
  '<=': (order) => order <= 0,
  '>=': (order) => order >= 0,
}
export function matcher(criterion) {
  const one = single(criterion)
  if (typeof one !== 'string') return (value) => value === one
  const [, operator = '=', rest] = /^(<=|>=|<>|[=<>])?([\s\S]*)$/.exec(one)
  if (/[*?~]/.test(rest)) throw new Error('unsupported')
  const wanted = rest !== '' && !Number.isNaN(Number(rest)) ? Number(rest) : rest
  return (value) =>
    typeof value === typeof wanted
      ? COMPARISONS[operator](compare(value, wanted))
      : operator === '<>' || (operator === '=' && wanted === '' && value === undefined)
}
function matching(values, pairs) {
  const tests = []
  for (let i = 0; i < pairs.length; i += 2) tests.push([list(pairs[i]), matcher(pairs[i + 1])])
  if (tests.some(([range]) => range.length !== values.length)) throw new Error('unsupported')
  return values.filter((_, i) => tests.every(([range, test]) => test(range[i])))
}
const average = (values) => {
  if (values.length === 0) throw new FormulaError()
  return sum(values) / values.length
}
const FUNCTIONS = {
  SUM: (...args) => sum(numbers(args)),
  AVERAGE: (...args) => average(numbers(args)),
  COUNT: (...args) => numbers(args).length,
  COUNTA: (...args) => flat(args).filter((value) => value !== undefined).length,
  MIN: (...args) => numbers(args).reduce((a, b) => Math.min(a, b), Infinity),
  MAX: (...args) => numbers(args).reduce((a, b) => Math.max(a, b), -Infinity),
  ABS: (value) => Math.abs(number(value)),
  INT: (value) => Math.floor(number(value)),
  ROUND: rounded(Math.round),
  ROUNDUP: rounded(Math.ceil),
  ROUNDDOWN: rounded(Math.floor),
  AND: (...args) => flat(args).every(Boolean),
  OR: (...args) => flat(args).some(Boolean),
  NOT: (value) => !single(value),
  SUMIF: (range, criterion, values = range) =>
    sum(numbers([matching(list(values), [range, criterion])])),
  AVERAGEIF: (range, criterion, values = range) =>
    average(numbers([matching(list(values), [range, criterion])])),
  COUNTIF: (range, criterion) => matching(list(range), [range, criterion]).length,
  SUMIFS: (values, ...pairs) => sum(numbers([matching(list(values), pairs)])),
  COUNTIFS: (...pairs) => matching(list(pairs[0]), pairs).length,
}
const BINARY = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']]

/**
 * The value of a formula, or undefined when it uses something this does not calculate. The
 * spreadsheet program calculates again when it opens the file.
 */
export function evaluate(formula, home, sheets) {
  let all
  let at = 0
  const next = (op) => all[at]?.op === op && ++at > 0
  const expect = (op) => {
    if (!next(op)) throw new Error('unsupported')
  }
  function reference({ sheet, ref }) {
    const source = sheets(sheet ? sheetName(sheet) : home)
    if (!source) throw new Error('unsupported')
    const [first, last = first] = ref.split(':').map(parseEnd)
    const [top, bottom] = [first.row ?? 1, last.row ?? source.lastRow]
    const [left, right] = [first.column ?? 1, last.column ?? source.lastColumn]
    if ((bottom - top + 1) * (right - left + 1) > MAX_RANGE) throw new Error('unsupported')
    const values = []
    for (let row = top; row <= bottom; row++)
      for (let column = left; column <= right; column++) values.push(source.value(row, column))
    return values
  }
  /** Skipped branches are parsed too, so an error in them must wait until they are used. */
  function argument() {
    const start = at
    try {
      const value = binary(0)
      return () => value
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error
      at = start
      for (let depth = 0; at < all.length; at++) {
        const { op, call } = all[at]
        if (depth === 0 && (op === ',' || op === ')')) break
        if (op === '(' || call) depth++
        if (op === ')') depth--
      }
      return () => {
        throw error
      }
    }
  }
  function call(name) {
    const args = []
    if (!next(')')) {
      do args.push(argument())
      while (next(','))
      expect(')')
    }
    if (name === 'IF') return single(args[0]()) ? args[1]() : args[2] ? args[2]() : false
    if (name === 'IFERROR') {
      try {
        return args[0]()
      } catch (error) {
        if (error instanceof FormulaError) return args[1]()
        throw error
      }
    }
    if (!Object.hasOwn(FUNCTIONS, name)) throw new Error('unsupported')
    const result = FUNCTIONS[name](...args.map((arg) => arg()))
    return Number.isFinite(result) || typeof result === 'boolean' ? result : 0
  }
  function atom() {
    const token = all[at++]
    if (!token) throw new Error('unsupported')
    if (token.number !== undefined) return Number(token.number)
    if (token.text !== undefined) return token.text.replaceAll('""', '"')
    if (token.bool) return token.bool === 'TRUE'
    if (token.ref) return reference(token)
    if (token.call) return call(token.call)
    if (token.op === '(') {
      const value = binary(0)
      expect(')')
      return value
    }
    if (token.op === '-') return -number(atom())
    if (token.op === '+') return atom()
    throw new Error('unsupported')
  }
  function percent() {
    let value = atom()
    while (next('%')) value = number(value) / 100
    return value
  }
  function binary(level) {
    if (level === BINARY.length) return percent()
    let left = binary(level + 1)
    for (let op = all[at]?.op; op && BINARY[level].includes(op); op = all[at]?.op) {
      at++
      const right = binary(level + 1)
      if (level === 0) left = COMPARISONS[op](compare(left, right))
      else if (op === '&') left = `${single(left) ?? ''}${single(right) ?? ''}`
      else {
        const [a, b] = [number(left), number(right)]
        if (op === '/' && b === 0) throw new FormulaError()
        left = { '+': a + b, '-': a - b, '*': a * b, '/': a / b, '^': a ** b }[op]
      }
    }
    return left
  }
  try {
    all = tokens(formula)
    const value = single(binary(0))
    if (at < all.length) return undefined
    return typeof value === 'number' ? Number(value.toPrecision(15)) : (value ?? 0)
  } catch {
    return undefined
  }
}
