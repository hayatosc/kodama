const DAY_MS = 86_400_000
const DATE = /^\d{4}-\d{2}-\d{2}$/
const REST = /^(?:休|公休|定休|祝|[-ー–—/×]+$)/
const WEEKDAY_OR_NUMBER = /^(?:[(（]?[日月火水木金土](?:曜日?)?[)）]?|(?=.*\d)[\d.,:%¥円-]+)$/
const FEWEST_TURNS = 3
const FEWEST_PEOPLE = 2
/** With fewer days between them, a pattern that never occurs may be mere chance. */
const FEWEST_FOR_PATTERN = 6
const MOST_DAYS = 400
const STEPS = 60_000
const ATTEMPTS = 3
const BROKEN = 1_000

/** Days off that a person has asked for, which nobody may fill again. */
const LEAVE = /^(?:有|年休|代休|特休|欠|希)/
const TOTAL = /合計|小計|人数|回数|^計$/
const MOST_MARKS = 8
const LONGEST_MARK = 6
const FEWEST_DATES = 7
const USUAL_DAYS_IN_ROW = 5

export const weekdayOf = (date) => '日月火水木金土'[new Date(date).getUTCDay()]
const follows = (earlier, later) => Date.parse(later) - Date.parse(earlier) === DAY_MS

export const namesIn = (text) =>
  text
    .split(/[、,，/／・\n]/)
    .map((name) => name.trim())
    .filter((name) => name !== '' && !REST.test(name))

const isPeople = (names) => names.length > 0 && !names.some((name) => WEEKDAY_OR_NUMBER.test(name))

/** People who take turns from date to date, by a single column of names. */
function takeTurns(days, column) {
  const own = Map.groupBy(
    days.flatMap(({ date, cells }) => cells[column].map((name) => ({ date, name }))),
    ({ name }) => name,
  )
  if (!isPeople([...own.keys()])) return false
  const alone = [...own.values()].filter(
    (turns) =>
      turns.length >= FEWEST_TURNS &&
      !turns.some(({ date }, i) => i > 0 && follows(turns[i - 1].date, date)),
  )
  return alone.length >= FEWEST_PEOPLE
}

/** The columns of a table with a row per date that make a rota: one with turns, or several that share people. */
export function rotaColumns(days) {
  if (days.length < FEWEST_TURNS || new Set(days.map(({ date }) => date)).size !== days.length)
    return []
  const often = days[0].cells.map((_, column) => {
    const names = days.flatMap(({ cells }) => cells[column])
    return isPeople(names)
      ? new Set(names.filter((name) => names.filter((one) => one === name).length >= FEWEST_PEOPLE))
      : new Set()
  })
  const shared = often.flatMap((names, column) =>
    often.some(
      (others, other) => other !== column && names.intersection(others).size >= FEWEST_PEOPLE,
    )
      ? [column]
      : [],
  )
  if (shared.length > 0) return shared
  const single = often.findIndex((_, column) => takeTurns(days, column))
  return single < 0 ? [] : [single]
}

/**
 * A table with a row per person and a column per date, whose cells hold marks such as 早 or 休.
 * `rows` are the texts of its cells, and dates are written as 2027-01-18.
 */
export function rotaGrid(rows, monthText) {
  const [, year, month] = /(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(monthText) ?? []
  const dayOf = (text) =>
    DATE.test(text)
      ? text
      : year && /^\d{1,2}日?$/.test(text)
        ? `${year}-${month.padStart(2, '0')}-${String(parseInt(text, 10)).padStart(2, '0')}`
        : undefined
  for (const [headRow, head] of rows) {
    const dates = [...head].flatMap(([column, text]) => {
      const date = dayOf(text)
      return date && !Number.isNaN(Date.parse(date)) ? [{ column, date }] : []
    })
    const isRun = dates.every(({ date }, i) => i === 0 || follows(dates[i - 1].date, date))
    if (dates.length < FEWEST_DATES || !isRun) continue
    const people = [...rows].flatMap(([row, cells]) => {
      if (row <= headRow) return []
      const name = [...cells].find(([column, text]) => column < dates[0].column && text !== '')?.[1]
      const marks = dates.map(({ column }) => cells.get(column) ?? '')
      const isMarked =
        marks.some((mark) => mark !== '') && !marks.some((mark) => WEEKDAY_OR_NUMBER.test(mark))
      return name && isMarked && !TOTAL.test(name) ? [{ row, name, marks }] : []
    })
    const used = [...new Set(people.flatMap(({ marks }) => marks))].filter((mark) => mark !== '')
    const shifts = used.filter((mark) => !REST.test(mark) && !LEAVE.test(mark))
    if (
      people.length < FEWEST_PEOPLE ||
      shifts.length === 0 ||
      used.length > MOST_MARKS ||
      used.some((mark) => mark.length > LONGEST_MARK) ||
      new Set(people.map(({ name }) => name)).size !== people.length
    )
      continue
    const rests = Map.groupBy(
      people.flatMap(({ marks }) => marks).filter((mark) => mark === '' || REST.test(mark)),
      (mark) => mark,
    )
    return {
      people,
      shifts,
      rest: [...rests].sort(([, a], [, b]) => b.length - a.length)[0]?.[0] ?? '',
      leave: Object.fromEntries(
        people.map(({ name, marks }) => [
          name,
          dates.flatMap(({ date }, i) => (LEAVE.test(marks[i]) ? [date] : [])),
        ]),
      ),
      days: dates.map(({ column, date }, i) => ({
        column,
        date,
        cells: shifts.map((shift) =>
          people.flatMap(({ name, marks }) => (marks[i] === shift ? [name] : [])),
        ),
      })),
    }
  }
  return undefined
}

function pick(all, name, what) {
  const found =
    all.find((one) => one === name) ?? all.find((one) => one.includes(name) || name.includes(one))
  if (found === undefined) throw new Error(`${what} ${name} is not in the rota: ${all.join(', ')}`)
  return found
}

function datesOf(given) {
  const wrong = [given].flat().find((date) => !DATE.test(date))
  if (wrong !== undefined) throw new Error(`Write dates as 2027-01-18, not ${wrong}`)
  return new Set([given].flat())
}

const entries = (given) => Object.entries(given ?? {})

/** What the present rota keeps to, for the conditions that the author has not told again. */
function habits(days, shifts, people) {
  const works = (day, person, shift) => day.cells[shift].includes(person)
  const next = days.flatMap((day, i) => (i > 0 && follows(days[i - 1].date, day.date) ? [i] : []))
  let longest = 1
  for (const person of people) {
    let run = 0
    for (const [i, { date, cells }] of days.entries()) {
      const linked = i > 0 && follows(days[i - 1].date, date)
      run = cells.flat().includes(person) ? (linked ? run : 0) + 1 : 0
      longest = Math.max(longest, run)
    }
  }
  const turns = (person, shift) => days.filter((day) => works(day, person, shift)).length
  const notNextDay = shifts.flatMap((_, first) =>
    shifts.flatMap((_, second) =>
      first !== second &&
      next.length >= FEWEST_FOR_PATTERN &&
      !next.some((i) =>
        people.some(
          (person) => works(days[i - 1], person, first) && works(days[i], person, second),
        ),
      )
        ? [[shifts[first], shifts[second]]]
        : [],
    ),
  )
  const cannot = people.flatMap((person) => {
    const counts = shifts.map((_, shift) => turns(person, shift))
    if (counts.reduce((sum, count) => sum + count, 0) < FEWEST_FOR_PATTERN) return []
    const never = shifts.filter((_, shift) => counts[shift] === 0)
    return never.length > 0 ? [[person, never]] : []
  })
  return {
    maxInRow: longest === 1 ? 1 : Math.max(longest, USUAL_DAYS_IN_ROW),
    notNextDay,
    cannot: Object.fromEntries(cannot),
  }
}

/** The same request gives the same rota. */
function randomFrom(seed) {
  let state = seed
  return (below) => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return (((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * below
  }
}

/** Conditions weigh far more than changes and even turns, so a cost below BROKEN meets them all. */
/** Who waited longest comes next, a start that is often as good as it gets. */
function longestWaiting(slots, people) {
  const latest = people.map(() => -1)
  return slots.map(({ allowed, now }, i) => {
    const next = allowed.includes(now)
      ? now
      : allowed.reduce((one, other) => (latest[other] < latest[one] ? other : one))
    latest[next] = i
    return next
  })
}

function solve({ slots, dates, shifts, people, maxInRow, pairs, weights }) {
  const width = shifts.length
  const linked = dates.map((date, i) => i > 0 && follows(dates[i - 1], date))
  const costOf = (grid) => {
    let cost = 0
    let total = 0
    let run = 0
    const each = Array(width).fill(0)
    for (let day = 0; day < dates.length; day++) {
      const at = day * width
      let today = 0
      for (let shift = 0; shift < width; shift++) {
        today += grid[at + shift]
        each[shift] += grid[at + shift]
      }
      if (today > 1) cost += BROKEN * (today - 1)
      if (linked[day])
        for (const [first, second] of pairs)
          if (grid[at - width + first] > 0 && grid[at + second] > 0) cost += BROKEN
      run = today > 0 ? (linked[day] ? run : 0) + 1 : 0
      if (run > maxInRow) cost += BROKEN
      total += today
    }
    cost += weights.even * total * total
    for (const count of each) cost += weights.even * count * count * 0.5
    return cost
  }
  const free = slots.flatMap(({ allowed }, i) => (allowed.length > 1 ? [i] : []))
  let best
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const random = randomFrom(attempt + 1)
    const chosen =
      attempt === 0
        ? longestWaiting(slots, people)
        : slots.map(({ allowed, now }) =>
            allowed.includes(now) ? now : allowed[Math.floor(random(allowed.length))],
          )
    const grids = people.map(() => new Uint8Array(dates.length * width))
    const put = (slot, person, by) => {
      grids[person][slots[slot].day * width + slots[slot].shift] += by
    }
    for (const [i, person] of chosen.entries()) put(i, person, 1)
    const changeCost = (slot, person) => (slots[slot].before.includes(person) ? 0 : weights.change)
    const costs = grids.map(costOf)
    let cost =
      costs.reduce((sum, one) => sum + one, 0) +
      chosen.reduce((sum, person, slot) => sum + changeCost(slot, person), 0)
    const keep = () => {
      if (!best || cost < best.cost - 1e-9) best = { cost, chosen: [...chosen] }
    }
    keep()
    for (let step = 0; step < STEPS && free.length > 0; step++) {
      const heat = weights.heat * 0.002 ** (step / STEPS)
      const slot = free[Math.floor(random(free.length))]
      const from = chosen[slot]
      const other = random(1) < 0.5 ? free[Math.floor(random(free.length))] : undefined
      const to =
        other === undefined
          ? slots[slot].allowed[Math.floor(random(slots[slot].allowed.length))]
          : chosen[other]
      if (to === from || (other !== undefined && !slots[other].allowed.includes(from))) continue
      if (!slots[slot].allowed.includes(to)) continue
      const moves =
        other === undefined
          ? [[slot, from, to]]
          : [
              [slot, from, to],
              [other, to, from],
            ]
      for (const [one, old, person] of moves) {
        put(one, old, -1)
        put(one, person, 1)
      }
      const after = [costOf(grids[from]), costOf(grids[to])]
      const difference =
        after[0] +
        after[1] -
        costs[from] -
        costs[to] +
        moves.reduce(
          (sum, [one, old, person]) => sum + changeCost(one, person) - changeCost(one, old),
          0,
        )
      if (difference <= 0 || random(1) < Math.exp(-difference / heat)) {
        for (const [one, , person] of moves) chosen[one] = person
        costs[from] = after[0]
        costs[to] = after[1]
        cost += difference
        keep()
      } else
        for (const [one, old, person] of moves) {
          put(one, person, -1)
          put(one, old, 1)
        }
    }
  }
  return best
}

function broken(days, shifts, people, { maxInRow, notNextDay }) {
  const found = []
  for (const person of people) {
    let run = 0
    for (const [i, { date, cells }] of days.entries()) {
      const linked = i > 0 && follows(days[i - 1].date, date)
      const today = cells.flat().filter((name) => name === person).length
      if (today > 1) found.push(`${person} twice on ${date}`)
      run = today > 0 ? (linked ? run : 0) + 1 : 0
      if (run > maxInRow) found.push(`${person} ${run} days in a row on ${date}`)
      if (linked)
        for (const [first, second] of notNextDay)
          if (
            days[i - 1].cells[shifts.indexOf(first)].includes(person) &&
            cells[shifts.indexOf(second)].includes(person)
          )
            found.push(`${person} ${first} before ${second} on ${date}`)
    }
  }
  return found
}

class Unmet extends Error {}

/** Turns that everybody takes alone come one day at a time, and shifts in weeks of work. */
const usualDaysInRow = (shifts) =>
  shifts.length === 1 ? [1, 2, 3, USUAL_DAYS_IN_ROW] : [USUAL_DAYS_IN_ROW]

/** Fills the days again under every condition: evenly for a new rota, else with as few changes as it can. */
export function planRota(days, shifts, given) {
  const isNew = days.every(({ cells }) => cells.flat().length === 0)
  if (isNew && given.maxInRow === undefined)
    for (const maxInRow of usualDaysInRow(shifts))
      try {
        return planWithin(days, shifts, { ...given, maxInRow })
      } catch (error) {
        if (!(error instanceof Unmet)) throw error
      }
  return planWithin(days, shifts, given)
}

function planWithin(days, shifts, given) {
  if (given.absent === null || typeof given.absent !== 'object' || Array.isArray(given.absent))
    throw new Error(
      'rota needs absent: everybody who cannot work on a date by all that the user has said so far, such as { "佐藤": ["2027-01-18", "2027-01-19"] }, or {}',
    )
  const present = [...new Set(days.flatMap(({ cells }) => cells.flat()))]
  const everybody = [...new Set([...present, ...(given.people ?? [])])]
  const formula = everybody.find((name) => /^[=+@]/.test(name))
  if (formula) throw new Error(`A name must not start like a formula: ${formula}`)
  const leaving = new Set((given.without ?? []).map((name) => pick(everybody, name, 'Person')))
  const people = everybody.filter((person) => !leaving.has(person))
  const isNew = present.length === 0
  const conditions = {
    maxInRow: undefined,
    ...(isNew ? { notNextDay: [], cannot: {} } : habits(days, shifts, present)),
    ...Object.fromEntries(
      ['maxInRow', 'notNextDay', 'cannot'].flatMap((key) =>
        given[key] === undefined ? [] : [[key, given[key]]],
      ),
    ),
  }
  const pairs = conditions.notNextDay.map((pair) =>
    pair.map((name) => shifts.indexOf(pick(shifts, name, 'Shift'))),
  )
  const away = new Map(
    entries(given.absent).map(([name, dates]) => [pick(everybody, name, 'Person'), datesOf(dates)]),
  )
  const barred = new Map(
    entries(conditions.cannot).map(([name, never]) => [
      pick(everybody, name, 'Person'),
      [never].flat().map((shift) => shifts.indexOf(pick(shifts, shift, 'Shift'))),
    ]),
  )
  const fixed = new Map()
  for (const [date, who] of entries(given.assign)) {
    const day = days.findIndex((one) => one.date === date)
    if (day < 0) throw new Error(`The rota has no row for ${date}`)
    if (typeof who === 'string' && shifts.length > 1 && !REST.test(who))
      throw new Error(
        `Name the shift for ${date}: assign: { "${date}": { "${shifts[0]}": "${who}" } }`,
      )
    const each =
      typeof who === 'string'
        ? shifts.map((shift) => [shift, REST.test(who) ? [] : who])
        : entries(who)
    for (const [shift, names] of each)
      fixed.set(
        `${day}:${shifts.indexOf(pick(shifts, shift, 'Shift'))}`,
        [names]
          .flat()
          .filter((name) => !REST.test(name))
          .map((name) => pick(people, name, 'Person')),
      )
  }
  const slots = days.flatMap(({ date, cells, size }, day) =>
    shifts.flatMap((shift, column) => {
      const names = fixed.get(`${day}:${column}`)
      const now = cells[column]
      const count = names?.length ?? size?.[column] ?? now.length
      const able = people.flatMap((person, i) =>
        away.get(person)?.has(date) || barred.get(person)?.includes(column) ? [] : [i],
      )
      if (count > able.length && !names)
        throw new Error(
          `Nobody is left for ${shifts.length > 1 ? `${shift} on ` : ''}${date}. Tell the user`,
        )
      return Array.from({ length: count }, (_, i) => {
        const named = names?.[i]
        if (named && away.get(named)?.has(date)) throw new Error(`${named} is absent on ${date}`)
        return {
          day,
          shift: column,
          allowed: named ? [people.indexOf(named)] : able,
          now: people.indexOf(now[i]),
          before: now.map((name) => people.indexOf(name)),
        }
      })
    }),
  )
  const even = isNew || given.balance === true
  const { chosen } = solve({
    slots,
    dates: days.map(({ date }) => date),
    shifts,
    people,
    maxInRow: conditions.maxInRow ?? Infinity,
    pairs,
    weights: even ? { even: 4, change: 0.05, heat: 40 } : { even: 0.02, change: 10, heat: 60 },
  }) ?? { chosen: [] }
  const filled = days.map(({ date }, day) => ({
    date,
    cells: shifts.map((_, shift) =>
      slots.flatMap((slot, i) =>
        slot.day === day && slot.shift === shift ? [people[chosen[i]]] : [],
      ),
    ),
  }))
  const problems = broken(filled, shifts, people, {
    maxInRow: conditions.maxInRow ?? Infinity,
    notNextDay: conditions.notNextDay.map((pair) =>
      pair.map((name) => pick(shifts, name, 'Shift')),
    ),
  })
  if (problems.length > 0)
    throw new Unmet(
      `No rota was found that meets every condition. The closest one still has: ${problems.slice(0, 5).join('; ')}. Tell the user which condition to relax. The conditions were ${JSON.stringify(conditions)}; one that the user did not ask for may be given again, looser`,
    )
  const turns = Object.fromEntries(
    people.map((person) => {
      const counts = shifts.map(
        (_, shift) => filled.filter(({ cells }) => cells[shift].includes(person)).length,
      )
      return [
        person,
        shifts.length === 1
          ? counts[0]
          : {
              ...Object.fromEntries(shifts.map((shift, i) => [shift, counts[i]])),
              total: counts.reduce((sum, count) => sum + count, 0),
            },
      ]
    }),
  )
  return { days: filled, turns, conditions }
}

/** The rows of a new rota: closed days stay empty of people and say why. */
export function newRotaDays({ from, to, shifts, need, closed }, holidayOf) {
  if (!Array.isArray(closed))
    throw new Error(
      'A new rota needs closed: ["土", "日", "祝"] for an office, only the days that the user named for a shop, which works on holidays, and [] for a home or work on every day',
    )
  datesOf([from, to])
  const count = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
  if (!(count >= 1 && count <= MOST_DAYS)) throw new Error(`from ${from} to ${to} is no period`)
  const dates = Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(from) + i * DAY_MS).toISOString().slice(0, 10),
  )
  const holidays = dates.filter((date) => holidayOf(date) !== undefined)
  if (holidays.length > 0 && holidays.every((date) => closed.includes(date)))
    throw new Error(
      `closed lists every national holiday by its date: ${holidays.join(', ')}. A place that is open all year (年中無休) works on them, so leave them out. When the user did say that holidays are off, write "祝" instead of the dates`,
    )
  return dates.map((date) => {
    const holiday = holidayOf(date)
    const isClosed =
      closed.includes(date) ||
      closed.some((day) => String(day).replace(/曜日?$/, '') === weekdayOf(date)) ||
      (holiday !== undefined && closed.some((day) => String(day).startsWith('祝')))
    return {
      date,
      isClosed,
      holiday,
      cells: shifts.map(() => []),
      size: shifts.map((shift) =>
        isClosed ? 0 : typeof need === 'number' ? need : (need?.[shift] ?? 1),
      ),
    }
  })
}
