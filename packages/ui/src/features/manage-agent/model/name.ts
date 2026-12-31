import * as v from 'valibot'

export const DISPLAY_NAME_MAX_LENGTH = 100

const count = (length: number): string => length.toLocaleString('ja-JP')

export const DisplayName = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, '名前を入力してください'),
  v.maxLength(
    DISPLAY_NAME_MAX_LENGTH,
    `名前は${count(DISPLAY_NAME_MAX_LENGTH)}文字以内にしてください`,
  ),
)

export function changedName(base: string | undefined, draft: string): string | undefined {
  const name = draft.trim()
  return base === undefined || name === base ? undefined : name
}
