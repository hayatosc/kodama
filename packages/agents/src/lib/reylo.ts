import type { Cardinality, ParamsArg, Query } from 'reylo'

export function prepareQuery<Params, Row, C extends Cardinality, E>(
  d1: D1Database,
  query: Query<Params, Row, C, 'sqlite', E>,
  ...args: ParamsArg<Params>
): D1PreparedStatement {
  const sq = query['~standard'].query
  return d1.prepare(sq.text).bind(...sq.encode(args[0] ?? {}))
}

export async function runBatch(
  d1: D1Database,
  statements: readonly D1PreparedStatement[],
): Promise<D1Result[]> {
  if (statements.length === 0) return []
  return d1.batch([...statements])
}

export async function runChanges<Params, Row, C extends Cardinality, E>(
  d1: D1Database,
  query: Query<Params, Row, C, 'sqlite', E>,
  ...args: ParamsArg<Params>
): Promise<number> {
  const result = await prepareQuery(d1, query, ...args).run()
  return result.meta.changes ?? 0
}

export function parseEnum<const T extends readonly [string, ...string[]]>(
  allowed: T,
  value: string,
  label = 'value',
): T[number] {
  for (const candidate of allowed) {
    if (candidate === value) return candidate
  }
  throw new TypeError(`Unexpected ${label}: ${value}`)
}

export function parseNullableEnum<const T extends readonly [string, ...string[]]>(
  allowed: T,
  value: string | null,
  label = 'value',
): T[number] | null {
  return value === null ? null : parseEnum(allowed, value, label)
}

export function parseJsonValue(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw)
  return parsed
}

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = []
  let start = 0
  let hasToken = false
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]
    if (ch === '-' && next === '-') {
      i += 2
      while (i < sql.length && sql[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      hasToken = true
      i += 1
      while (i < sql.length) {
        if (sql[i] === ch) {
          if (sql[i + 1] === ch) i += 2
          else {
            i += 1
            break
          }
        } else {
          i += 1
        }
      }
      continue
    }
    if (ch === ';') {
      if (hasToken) {
        const stmt = sql.slice(start, i).trim()
        if (stmt.length > 0) statements.push(stmt)
      }
      i += 1
      start = i
      hasToken = false
      continue
    }
    if (ch !== undefined && !/\s/.test(ch)) hasToken = true
    i += 1
  }
  if (hasToken) {
    const tail = sql.slice(start).trim()
    if (tail.length > 0) statements.push(tail)
  }
  return statements
}
