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

/** The ends of each reference in a formula, and the sheet it names. */
export function referencesOf(formula) {
  const found = []
  mapReferences(formula, (ends, name) => {
    found.push([ends[0], ends[1], name])
    return ends
  })
  return found
}

/** Functions newer than the file format; Excel shows #NAME? for them without this prefix. */
const NEWER = /(?<![\p{L}\p{N}_.])(XLOOKUP|XMATCH|IFS|SWITCH|TEXTJOIN|CONCAT|MAXIFS|MINIFS)\(/gu
export const storedFormula = (formula) =>
  formula.replace(/"(?:[^"]|"")*"|[^"]+/g, (part) =>
    part.startsWith('"') ? part : part.replace(NEWER, '_xlfn.$1('),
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
function pattern(text) {
  const source = text.replace(/~([*?~])|([*?])|[^*?~]+|~/g, (part, literal, wild) =>
    wild
      ? wild === '*'
        ? '[^]*'
        : '[^]'
      : (literal ?? part).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'),
  )
  const test = new RegExp(`^${source}$`, 'iu')
  return (value) => typeof value === 'string' && test.test(value)
}
export function matcher(criterion) {
  const one = single(criterion)
  if (typeof one !== 'string') return (value) => value === one
  const [, operator = '=', rest] = /^(<=|>=|<>|[=<>])?([\s\S]*)$/.exec(one)
  if (/[*?~]/.test(rest)) {
    if (!['=', '<>'].includes(operator)) throw new Error('unsupported')
    const test = pattern(rest)
    return operator === '=' ? test : (value) => !test(value)
  }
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
const blankAsZero = (value) => value ?? 0
const text = (value) => {
  const one = single(value) ?? ''
  return typeof one === 'boolean' ? String(one).toUpperCase() : String(one)
}
const EPOCH_DAYS = 25_569
const DAY = 86_400_000
const serial = (year, month, day) => Math.round(Date.UTC(year, month - 1, day) / DAY) + EPOCH_DAYS
function dateOf(value) {
  const one = single(value)
  const [, year, month, day] =
    (typeof one === 'string' && /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(one)) || []
  const days = year ? serial(Number(year), Number(month), Number(day)) : number(value)
  const date = new Date((Math.floor(days) - EPOCH_DAYS) * DAY)
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay()]
}
function shiftMonths(value, months) {
  const [year, month, day] = dateOf(value)
  const target = month + Math.trunc(number(months))
  const last = new Date(Date.UTC(year, target, 0)).getUTCDate()
  return serial(year, target, Math.min(day, last))
}
/** The place of a value: the exact one, or in sorted values the last that is not greater. */
function placeOf(wanted, values, sorted) {
  const key = single(wanted)
  const exact =
    typeof key === 'string' && /[*?~]/.test(key)
      ? pattern(key)
      : (value) => compare(value, key) === 0
  if (
    sorted &&
    !values
      .filter((value) => typeof value === typeof key)
      .every((value, i, all) => i === 0 || compare(all[i - 1], value) <= 0)
  )
    throw new Error('unsupported')
  const found = sorted
    ? values.findLastIndex((value) => typeof value === typeof key && compare(value, key) <= 0)
    : values.findIndex((value) => value !== undefined && exact(value))
  if (found < 0) throw new FormulaError()
  return found
}
function lookUp(wanted, table, at, sorted, isRow) {
  const cells = list(table)
  const width = table.width ?? 1
  const height = cells.length / width
  const index = Math.trunc(number(at)) - 1
  if (index < 0 || index >= (isRow ? height : width)) throw new FormulaError()
  const keys = isRow ? cells.slice(0, width) : cells.filter((_, i) => i % width === 0)
  const found = placeOf(wanted, keys, sorted === undefined || Boolean(single(sorted)))
  return blankAsZero(cells[isRow ? index * width + found : found * width + index])
}
const FORMATS = { yyyy: 0, yy: 0, mm: 1, m: 1, dd: 2, d: 2 }
function shownText(value, format) {
  const code = text(format)
  if (/^[-/. 年月日ymd]+$/.test(code)) {
    const date = dateOf(value)
    return code.replace(/y+|m+|d+/g, (part) => {
      if (!Object.hasOwn(FORMATS, part)) throw new Error('unsupported')
      return String(date[FORMATS[part]])
        .padStart(part.length, '0')
        .slice(part === 'yy' ? -2 : 0)
    })
  }
  const [, grouped, decimals] = /^(#,##)?0(?:\.(0+))?$/.exec(code) ?? []
  if (!/^(?:#,##)?0(?:\.0+)?$/.test(code)) throw new Error('unsupported')
  const digits = decimals?.length ?? 0
  return rounded(Math.round)(value, digits).toLocaleString('en-US', {
    useGrouping: Boolean(grouped),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}
const ordered = (values, place, order) => {
  const found = numbers([values]).sort(order)[Math.trunc(number(place)) - 1]
  if (found === undefined) throw new FormulaError()
  return found
}

const FUNCTIONS = {
  VLOOKUP: (wanted, table, column, sorted) => lookUp(wanted, table, column, sorted, false),
  HLOOKUP: (wanted, table, row, sorted) => lookUp(wanted, table, row, sorted, true),
  XLOOKUP: (wanted, keys, values, missing, ...rest) => {
    if (rest.length > 0 || list(keys).length !== list(values).length) throw new Error('unsupported')
    try {
      return blankAsZero(list(values)[placeOf(wanted, list(keys), false)])
    } catch (error) {
      if (error instanceof FormulaError && missing !== undefined) return single(missing)
      throw error
    }
  },
  MATCH: (wanted, values, kind = 1) => {
    if (number(kind) < 0) throw new Error('unsupported')
    return placeOf(wanted, list(values), number(kind) === 1) + 1
  },
  INDEX: (table, row, column) => {
    const cells = list(table)
    const width = table.width ?? 1
    const alone = column === undefined && width === cells.length
    const [y, x] = alone
      ? [1, number(row)]
      : [number(row), column === undefined ? 1 : number(column)]
    if (y < 1 || x < 1) throw new Error('unsupported')
    if (x > width || y > cells.length / width) throw new FormulaError()
    return blankAsZero(cells[(y - 1) * width + x - 1])
  },
  DATE: (year, month, day) => serial(number(year), number(month), number(day)),
  YEAR: (value) => dateOf(value)[0],
  MONTH: (value) => dateOf(value)[1],
  DAY: (value) => dateOf(value)[2],
  WEEKDAY: (value, kind = 1) => {
    const day = dateOf(value)[3]
    if (number(kind) === 1) return day + 1
    if (number(kind) === 2) return ((day + 6) % 7) + 1
    throw new Error('unsupported')
  },
  EDATE: shiftMonths,
  EOMONTH: (value, months) => {
    const [year, month] = dateOf(value)
    return serial(year, month + Math.trunc(number(months)) + 1, 0)
  },
  TEXT: shownText,
  VALUE: number,
  LEFT: (value, count = 1) => text(value).slice(0, number(count)),
  RIGHT: (value, count = 1) => (number(count) > 0 ? text(value).slice(-number(count)) : ''),
  MID: (value, start, count) =>
    text(value).slice(number(start) - 1, number(start) - 1 + number(count)),
  LEN: (value) => text(value).length,
  TRIM: (value) => text(value).trim().replace(/ +/g, ' '),
  CONCATENATE: (...args) => args.map(text).join(''),
  CONCAT: (...args) => flat(args).map(text).join(''),
  TEXTJOIN: (between, skipBlank, ...args) =>
    flat(args)
      .filter((value) => !single(skipBlank) || (value ?? '') !== '')
      .map(text)
      .join(text(between)),
  MOD: (value, by) => {
    if (number(by) === 0) throw new FormulaError()
    return number(value) - number(by) * Math.floor(number(value) / number(by))
  },
  LARGE: (values, place) => ordered(values, place, (a, b) => b - a),
  SMALL: (values, place) => ordered(values, place, (a, b) => a - b),
  MEDIAN: (...args) => {
    const all = numbers(args).sort((a, b) => a - b)
    return average([all[Math.floor((all.length - 1) / 2)], all[Math.ceil((all.length - 1) / 2)]])
  },
  RANK: (value, values, ascending = 0) => {
    const own = number(value)
    return numbers([values]).filter((one) => (number(ascending) ? one < own : one > own)).length + 1
  },
  SUMPRODUCT: (...args) => {
    const columns = args.map(list)
    if (columns.some((column) => column.length !== columns[0].length))
      throw new Error('unsupported')
    return sum(
      columns[0].map((_, i) =>
        columns.reduce(
          (total, column) => total * (typeof column[i] === 'number' ? column[i] : 0),
          1,
        ),
      ),
    )
  },
  AVERAGEIFS: (values, ...pairs) => average(numbers([matching(list(values), pairs)])),
  MAXIFS: (values, ...pairs) =>
    numbers([matching(list(values), pairs)]).reduce((a, b) => Math.max(a, b), -Infinity),
  MINIFS: (values, ...pairs) =>
    numbers([matching(list(values), pairs)]).reduce((a, b) => Math.min(a, b), Infinity),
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
    values.width = right - left + 1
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
    if (name === 'IFS') {
      for (let i = 0; i + 1 < args.length; i += 2) if (single(args[i]())) return args[i + 1]()
      throw new FormulaError()
    }
    if (!Object.hasOwn(FUNCTIONS, name)) throw new Error('unsupported')
    const result = FUNCTIONS[name](...args.map((arg) => arg()))
    return typeof result === 'number' && !Number.isFinite(result) ? 0 : result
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
    all = tokens(formula.replaceAll('_xlfn.', ''))
    const value = single(binary(0))
    if (at < all.length) return undefined
    return typeof value === 'number' ? Number(value.toPrecision(15)) : (value ?? 0)
  } catch {
    return undefined
  }
}
