import { columnLetters, columnNumber, referencesOf } from 'excel-formulas'
import { attribute, escapeXml } from 'office-package'

const AFTER_RULES =
  /<(?:dataValidations|hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
const AFTER_DROPDOWNS =
  /<(?:hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
const MAX_LIST_CHARACTERS = 255
const TOTAL_WORDS = /^(?:合計|総計|小計|総合計|計|total|subtotal|sum)(?:$|[\s（(:：])/i
const AGGREGATE = /^(?:SUM|SUBTOTAL|AGGREGATE|AVERAGE|COUNTA?|MIN|MAX)\(/

const isFilled = (cell) => cell.formula !== undefined || (cell.value ?? '') !== ''
const filledIn = (sheet, row) =>
  [...(sheet.rows.get(row)?.cells ?? [])].filter(([, cell]) => isFilled(cell))

export function isTotalRow(sheet, row) {
  const filled = filledIn(sheet, row).sort(([a], [b]) => a - b)
  const words = filled.find(([, { value }]) => typeof value === 'string')?.[1].value ?? ''
  return (
    TOTAL_WORDS.test(words) ||
    filled.some(
      ([, { formula = '' }]) =>
        AGGREGATE.test(formula) &&
        referencesOf(formula).some(([first, last]) => last && last.row !== first.row),
    )
  )
}

/** The table of a sheet: titles above the header and totals below the data are not part of it. */
export function tableOf(sheet) {
  const header = [...sheet.rows.keys()]
    .sort((a, b) => a - b)
    .find((row) => filledIn(sheet, row).length > 1)
  if (header === undefined) throw new Error(`${sheet.name} has no table`)
  let last = header
  while (filledIn(sheet, last + 1).length > 0 && !isTotalRow(sheet, last + 1)) last++
  const columns = filledIn(sheet, header).map(([column]) => column)
  return {
    header,
    first: header + 1,
    last,
    left: Math.min(...columns),
    right: Math.max(...columns),
  }
}

function columnNamed(sheet, name, header) {
  if (/^[A-Z]{1,3}$/.test(name)) return columnNumber(name)
  const found = filledIn(sheet, header).find(([, { value }]) => value === name)
  if (!found) throw new Error(`${sheet.name} has no column ${name}`)
  return found[0]
}

/** Numbers come before text and blanks last in both directions, as in a spreadsheet program. */
function compareValues(a, b, descending) {
  const [blankA, blankB] = [a, b].map((value) => value === undefined || value === '')
  if (blankA || blankB) return Number(blankA) - Number(blankB)
  const order =
    typeof a !== typeof b
      ? typeof a === 'number'
        ? -1
        : 1
      : typeof a === 'string'
        ? a.localeCompare(b, 'ja', { numeric: true })
        : a - b
  return descending ? -order : order
}

/** Where each row of the table goes: whole rows move, with formulas, comments and formats. */
export function sortMove(sheet, given) {
  const table = tableOf(sheet)
  const { by, descending = false, from = table.first, to = table.last, ...unknown } = given ?? {}
  const keys = (Array.isArray(by) ? by : [{ by, descending }]).map((key) => ({
    column: columnNamed(sheet, key.by, table.header),
    descending: Boolean(key.descending),
  }))
  if (Object.keys(unknown).length > 0 || from <= table.header || to < from)
    throw new Error('sort takes { by: "F", descending: true }, and from and to as row numbers')
  const inside = (row) => row >= from && row <= to
  const merged = [...sheet.tail.matchAll(/<mergeCell\b[^>]*>/g)].some(([tag]) =>
    attribute(tag, 'ref')
      .split(':')
      .some((cell) => inside(Number(cell.replace(/\D+/, '')))),
  )
  if (merged) throw new Error('Rows with merged cells cannot be sorted')
  const rows = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  for (const row of rows)
    for (const [column, { formula }] of sheet.rows.get(row)?.cells ?? []) {
      if (formula === undefined) continue
      const other = referencesOf(formula).some(
        ([first, last = first, name]) =>
          (name === undefined || name === sheet.name) &&
          first.row !== undefined &&
          !(first.row === row && last.row === row) &&
          !(first.row <= from && last.row >= to) &&
          (inside(first.row) || inside(last.row)),
      )
      if (other)
        throw new Error(
          `${columnLetters(column)}${row} is =${formula}, which uses other rows of the table and would be wrong after sorting`,
        )
    }
  const valueAt = (row, column) => {
    const cell = sheet.rows.get(row)?.cells.get(column)
    if (cell?.formula !== undefined && cell.value === undefined)
      throw new Error(
        `The value of ${columnLetters(column)}${row}, =${cell.formula}, is not known here, so it cannot be sorted by`,
      )
    return cell?.value
  }
  const order = rows.toSorted((a, b) => {
    for (const { column, descending: down } of keys) {
      const result = compareValues(valueAt(a, column), valueAt(b, column), down)
      if (result !== 0) return result
    }
    return a - b
  })
  const places = new Map(order.map((row, i) => [row, from + i]))
  return {
    axis: 'row',
    sorts: true,
    rows: [from, to],
    map: (first, last) =>
      first === last && places.has(first) ? [places.get(first), places.get(first)] : [first, last],
  }
}

function block(sheet, name, before, xml) {
  const found = new RegExp(`<${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${name}>)`).exec(sheet.tail)
  const inner = found?.[1] ?? ''
  const made = `<${name}>${xml(inner)}</${name}>`
  sheet.tail = found
    ? sheet.tail.replace(found[0], () => made)
    : sheet.tail.replace(before, (next) => made + next)
}

/** Lets the cells of a range be chosen from a list. */
export function addDropdown(sheet, range, choices) {
  const list = Array.isArray(choices)
    ? `"${choices.join(',')}"`
    : typeof choices === 'string' && choices.startsWith('=')
      ? choices.slice(1)
      : undefined
  if (!list || list === '""')
    throw new Error(
      'dropdowns takes the choices, such as { "E2:E": ["済", "未"] }, or cells that hold them, such as "=単価!$A$2:$A$4"',
    )
  if (
    Array.isArray(choices) &&
    (list.length > MAX_LIST_CHARACTERS || choices.some((one) => /[,"]/.test(String(one))))
  )
    throw new Error(
      'These choices are too long or have a comma. Write them into cells and give those, such as "=選択肢!$A$1:$A$20"',
    )
  const made = `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${range}"><formula1>${escapeXml(list)}</formula1></dataValidation>`
  block(sheet, 'dataValidations', AFTER_DROPDOWNS, (known) => {
    const kept = known.replace(
      /<dataValidation\b[^>]*?(?:\/>|>[\s\S]*?<\/dataValidation>)/g,
      (one) => (attribute(/^<[^>]*>/.exec(one)[0], 'sqref') === range ? '' : one),
    )
    return kept + made
  })
}

function condition(letters, row, criterion) {
  const cell = `$${letters}${row}`
  if (typeof criterion === 'number') return `${cell}=${criterion}`
  const [, operator = '=', rest] = /^(<=|>=|<>|[=<>])?([\s\S]*)$/.exec(String(criterion))
  const numeric = rest !== '' && !Number.isNaN(Number(rest))
  const test = `${cell}${operator}${numeric ? rest : `"${rest.replaceAll('"', '""')}"`}`
  return numeric && /[<>]/.test(operator) ? `AND(ISNUMBER(${cell}),${test})` : test
}

/** Colors rows by their values, and keeps doing so when the values change. */
export function addRule(sheet, { where, range }, style) {
  const conditions = Object.entries(where ?? {})
  if (conditions.length === 0) throw new Error('rules needs a where such as { E: "未" }')
  const table = tableOf(sheet)
  const area =
    range ??
    `${columnLetters(table.left)}${table.first}:${columnLetters(table.right)}${Math.max(table.first, table.last)}`
  const [, top] = /^[A-Z]{1,3}(\d+)/.exec(area) ?? []
  if (!top) throw new Error(`Write a range such as A2:F20, not ${area}`)
  const tests = conditions.map(([name, criterion]) =>
    condition(columnLetters(columnNamed(sheet, name, table.header)), top, criterion),
  )
  const formula = tests.length === 1 ? tests[0] : `AND(${tests.join(',')})`
  const priorities = Array.from(sheet.tail.matchAll(/<cfRule\b[^>]*>/g), ([tag]) =>
    Number(attribute(tag, 'priority') ?? 0),
  )
  const made = `<conditionalFormatting sqref="${area}"><cfRule type="expression" dxfId="${style}" priority="${Math.max(0, ...priorities) + 1}"><formula>${escapeXml(formula)}</formula></cfRule></conditionalFormatting>`
  sheet.tail = sheet.tail.replace(AFTER_RULES, (next) => made + next)
  return area
}
