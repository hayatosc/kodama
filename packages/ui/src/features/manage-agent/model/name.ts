import { validate } from 'uuid'
import * as v from 'valibot'

export const DISPLAY_NAME_MAX_LENGTH = 100
export const SLUG_MAX_LENGTH = 48

const count = (length: number): string => length.toLocaleString('ja-JP')

export function isSlug(value: string): boolean {
  return /^[a-z0-9-]{1,48}$/u.test(value) && !validate(value)
}

export const DisplayName = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, '名前を入力してください'),
  v.maxLength(
    DISPLAY_NAME_MAX_LENGTH,
    `名前は${count(DISPLAY_NAME_MAX_LENGTH)}文字以内にしてください`,
  ),
)

export const Slug = v.pipe(
  v.string(),
  v.trim(),
  v.check(
    isSlug,
    `スラッグは英小文字、数字、ハイフンの${count(SLUG_MAX_LENGTH)}文字以内にしてください（UUID の形は使えません）`,
  ),
)

type EditableName = { displayName: string; slug: string }

export function changedName(base: EditableName, draft: EditableName): Partial<EditableName> {
  const displayName = draft.displayName.trim()
  const slug = draft.slug.trim()
  return {
    ...(displayName === base.displayName ? {} : { displayName }),
    ...(slug === base.slug ? {} : { slug }),
  }
}
