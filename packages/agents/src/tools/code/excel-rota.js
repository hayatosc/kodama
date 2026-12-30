const DAY_MS = 86_400_000
const DATE = /^\d{4}-\d{2}-\d{2}$/
const FEWEST_TURNS = 3
const FEWEST_PEOPLE = 2
const REST = /^(?:休|公休|定休|祝|[-ー–—/×]+$)/
const WEEKDAY_OR_NUMBER = /^(?:[(（]?[日月火水木金土](?:曜日?)?[)）]?|[\d.,:%¥円-]+)$/
const CHANGE_COST = 1_000

const follows = (earlier, later) => Date.parse(later) - Date.parse(earlier) === DAY_MS

/** The people of a column in which they take turns from date to date, or nothing for other tables. */
export function rotaPeople(days) {
  if (new Set(days.map(({ date }) => date)).size !== days.length) return undefined
  const working = days.filter(({ person }) => person !== '' && !REST.test(person))
  if (working.some(({ person }) => WEEKDAY_OR_NUMBER.test(person))) return undefined
  const turns = Map.groupBy(working, ({ person }) => person)
  const alone = [...turns].filter(
    ([, own]) =>
      own.length >= FEWEST_TURNS &&
      !own.some(({ date }, i) => i > 0 && follows(own[i - 1].date, date)),
  )
  return alone.length >= FEWEST_PEOPLE
    ? [...turns].flatMap(([person, own]) => (own.length >= FEWEST_PEOPLE ? [person] : []))
    : undefined
}

function known(people, name) {
  const found = people.find(
    (person) => person === name || person.includes(name) || name.includes(person),
  )
  if (!found) throw new Error(`Nobody named ${name} is in the rota: ${people.join(', ')}`)
  return found
}

/** The cheapest person for each day, with nobody on two dates in a row unless that is allowed. */
function cheapest(days, choices, cost, mayRepeat) {
  let ends = new Map([[undefined, { cost: 0, picked: [] }]])
  for (const [i, { date }] of days.entries()) {
    const next = new Map()
    const linked = i > 0 && follows(days[i - 1].date, date) && !mayRepeat
    for (const person of choices[i])
      for (const [previous, path] of ends) {
        if (linked && previous === person && !REST.test(person)) continue
        const total = path.cost + cost(i, person)
        if (total < (next.get(person)?.cost ?? Infinity))
          next.set(person, { cost: total, picked: [...path.picked, person] })
      }
    ends = next
  }
  return [...ends.values()].sort((a, b) => a.cost - b.cost)[0]?.picked
}

const countOf = (people, picked) =>
  Object.fromEntries(
    people.map((person) => [person, picked.filter((one) => one === person).length]),
  )

/** Passes a turn from the busiest to the least busy, directly or through others. */
function passTurn(people, picked, fits) {
  const counts = countOf(people, picked)
  const [least, ...others] = [...people].sort((a, b) => counts[a] - counts[b])
  for (const busiest of others.reverse()) {
    if (counts[busiest] - counts[least] <= 1) return false
    const paths = [{ person: busiest, turns: [] }]
    const seen = new Set([busiest])
    for (const { person, turns } of paths)
      for (const to of people) {
        if (seen.has(to)) continue
        const day = picked.findIndex((one, i) => one === person && fits(i, to))
        if (day < 0) continue
        seen.add(to)
        paths.push({ person: to, turns: [...turns, { day, to }] })
        if (to !== least) continue
        const [first] = turns.length > 0 ? turns : [{ day, to }]
        picked[first.day] = first.to
        return true
      }
  }
  return false
}

/** Fills the working days of a rota again, changing as few of them as its conditions allow. */
export function planRota(all, { absent, assign = {}, people: added, balance, repeats }) {
  if (absent === null || typeof absent !== 'object' || Array.isArray(absent))
    throw new Error(
      'rota needs absent: everybody who cannot work on a date by all that the user has said so far, such as { "佐藤": ["2027-01-18", "2027-01-19"] }, or {}',
    )
  const present = rotaPeople(all)
  if (!present) throw new Error('This column is no rota with a row per date')
  const people = [...new Set([...present, ...(added ?? [])])]
  const away = new Map()
  for (const [name, dates] of Object.entries(absent)) {
    const wrong = [dates].flat().find((date) => !DATE.test(date))
    if (wrong) throw new Error(`Write the dates of absent as 2027-01-18, not ${wrong}`)
    away.set(known(people, name), new Set([dates].flat()))
  }
  const unknown = Object.keys(assign).find((date) => !all.some((day) => day.date === date))
  if (unknown) throw new Error(`The rota has no row for ${unknown}`)
  const days = all.filter(
    ({ date, person }) => date in assign || (person !== '' && !REST.test(person)),
  )
  const mayRepeat =
    repeats === true ||
    all.some(
      ({ date, person }, i) =>
        i > 0 &&
        people.includes(person) &&
        all[i - 1].person === person &&
        follows(all[i - 1].date, date),
    )
  const choices = days.map(({ date }) => {
    if (date in assign)
      return [REST.test(assign[date]) ? assign[date] : known(people, assign[date])]
    return people.filter((person) => !away.get(person)?.has(date))
  })
  const clash = days.findIndex(({ date }, i) => away.get(choices[i][0])?.has(date))
  if (clash >= 0) throw new Error(`${choices[clash][0]} is absent on ${days[clash].date}`)
  const before = countOf(
    people,
    days.map(({ person }) => person),
  )
  const changed = (i, person) => (days[i].person === person ? 0 : 1)
  const best = cheapest(
    days,
    choices,
    (i, person) => changed(i, person) * (CHANGE_COST + (before[person] ?? 0)),
    mayRepeat,
  )
  if (!best)
    throw new Error(
      'Nobody is left for some day without working two days in a row. Tell the user, or add repeats: true to rota when they accept that',
    )
  const fits = (i, person) =>
    choices[i].includes(person) &&
    (mayRepeat ||
      [i - 1, i + 1].every(
        (near) =>
          best[near] !== person ||
          !follows(days[Math.min(i, near)].date, days[Math.max(i, near)].date),
      ))
  for (let left = days.length * people.length; balance && left > 0; left--)
    if (!passTurn(people, best, fits)) break
  return {
    changed: days.flatMap(({ date, person }, i) =>
      best[i] === person ? [] : [{ date, from: person, to: best[i] }],
    ),
    turns: countOf(people, best),
  }
}
