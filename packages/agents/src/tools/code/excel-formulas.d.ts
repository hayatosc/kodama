interface Move {
  axis: 'row' | 'column'
  map: (from: number, to: number, grow?: boolean) => [number, number] | undefined
}
type Value = string | number | boolean | undefined
interface SheetValues {
  lastRow: number
  lastColumn: number
  value: (row: number, column: number) => Value
}
export function inserted(axis: Move['axis'], after: number, count: number): Move
export function moveFormula(formula: string, home: string, sheet: string, move: Move): string
export function shiftFormula(formula: string, rows: number, columns: number): string
export function matcher(criterion: Value): (value: Value) => boolean
export function evaluate(
  formula: string,
  home: string,
  sheets: (name: string) => SheetValues | undefined,
): Value
