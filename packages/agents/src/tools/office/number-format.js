const BUILT_IN = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '#,##0',
  6: '#,##0',
  7: '#,##0.00',
  8: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  37: '#,##0;(#,##0)',
  38: '#,##0;(#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;(#,##0.00)',
  41: '#,##0',
  42: '#,##0',
  43: '#,##0.00',
  44: '#,##0.00',
  48: '0.0E+0',
}
const TOKENS =
  /"([^"]*)"|\\(.)|[_*].|\[\$([^\]-]*)[^\]]*\]|(\[[^\]]*\])|(general)|([0#?][0#?,]*(?:\.[0#?]*)?,*|\.[0#?]+)|(E[+-]0+)|([^"\\])/gi
const CONDITION = /\[[<>=]/
const LARGEST_EXACT = 1e15

export const builtInFormat = (id) => BUILT_IN[id]

/** A number as its cell shows it. Formats that are not understood give the plain number. */
export function formatNumber(value, code = 'General') {
  if (CONDITION.test(code) || Math.abs(value) >= LARGEST_EXACT) return plain(value)
  const sections = sectionsOf(code)
  const [positive = [], negative, zero] = sections
  if (value < 0 && negative) return shown(-value, negative)
  if (value === 0 && zero) return shown(0, zero)
  const text = shown(Math.abs(value), positive)
  return value < 0 && /[1-9]/.test(text) ? `-${text}` : text
}

function plain(value) {
  return String(Number.isInteger(value) ? value : Number(value.toPrecision(10)))
}

function sectionsOf(code) {
  const sections = [[]]
  for (const match of code.matchAll(TOKENS)) {
    const [, quoted, escaped, currency, bracket, general, digits, exponent, other] = match
    if (other === ';') sections.push([])
    else if (general) sections.at(-1).push({ general })
    else if (digits) sections.at(-1).push({ digits })
    else if (exponent) sections.at(-1).push({ exponent })
    else if (bracket === undefined)
      sections.at(-1).push({ text: quoted ?? escaped ?? currency ?? other ?? '' })
  }
  return sections
}

function shown(value, section) {
  const text = section.map((part) => part.text ?? '').join('')
  const slots = section.filter((part) => part.digits)
  const exponent = section.some((part) => part.exponent)
  if (slots.length > 1 && (text.includes('/') || exponent)) return plain(value)
  if (exponent) return scientific(value, slots[0]?.digits ?? '0')
  const percent = section.filter((part) => part.text === '%').length
  const scaled = value * 100 ** percent
  const filled = slots.length > 1 ? spread(scaled, slots) : [digitsOf(scaled, slots[0]?.digits)]
  return section
    .map((part) => {
      if (part.general) return plain(scaled)
      return part.digits ? filled.shift() : part.text
    })
    .join('')
    .trim()
}

function digitsOf(value, pattern = '0') {
  const thousands = /,*$/.exec(pattern)[0].length
  const [whole, fraction = ''] = pattern.slice(0, pattern.length - thousands).split('.')
  const most = fraction.length
  const least = fraction.lastIndexOf('0') + 1
  const size = 10 ** most
  const rounded = Math.round(Number(((value / 1000 ** thousands) * size).toPrecision(15))) / size
  const [digits, decimals = ''] = rounded.toFixed(most).split('.')
  const kept = decimals.slice(0, Math.max(least, decimals.replace(/0+$/, '').length))
  const padded = (digits === '0' ? '' : digits).padStart(whole.split('0').length - 1, '0')
  const grouped = whole.includes(',') ? padded.replaceAll(/\B(?=(?:\d{3})+$)/g, ',') : padded
  return kept ? `${grouped}.${kept}` : grouped
}

/** Digits split by text, as in postal codes: each part takes its own number of them from the end. */
function spread(value, slots) {
  const sizes = slots.map(({ digits }) => digits.replaceAll(/[^0#?]/g, '').length)
  let rest = String(Math.round(value)).padStart(
    sizes.reduce((sum, size) => sum + size, 0),
    '0',
  )
  return sizes
    .map((size, index) => ({ size, index }))
    .toReversed()
    .map(({ size, index }) => {
      const cut = index === 0 ? 0 : rest.length - size
      const part = rest.slice(cut)
      rest = rest.slice(0, cut)
      return part
    })
    .toReversed()
}

function scientific(value, pattern) {
  const [digits, power] = value.toExponential(pattern.split('.')[1]?.length ?? 0).split('e')
  return `${digits}E${power[0]}${power.slice(1).padStart(2, '0')}`
}
