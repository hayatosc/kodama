import { parse } from 'csv-parse/browser/esm/sync'

export function parseCsv(text: string) {
  const records: string[][] = parse(text, {
    bom: true,
    relax_column_count: true,
    relax_quotes: true,
    to: 201,
  })
  const rows = records.slice(0, 200).map((row) => row.slice(0, 50))
  return { rows, truncated: records.length > rows.length || records.some((row) => row.length > 50) }
}
