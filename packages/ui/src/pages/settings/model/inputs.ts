import { validate } from 'uuid'
import * as v from 'valibot'
import { isRecord } from '#shared/lib/record.js'
import type { AgentSettings } from '@kodama/agents/protocol'

// The rules for what the settings screens send. The remote functions validate
// with these schemas, and the screens check the same schemas before sending,
// so a rule lives in one place and the error shows under its field.

export const DISPLAY_NAME_MAX_LENGTH = 100
export const SLUG_MAX_LENGTH = 48
export const CONFIG_COMMENT_MAX_LENGTH = 200
const SETTINGS_JSON_MAX_LENGTH = 200_000
const SECRET_MIN_LENGTH = 8
const SECRET_MAX_LENGTH = 16_384
const LOGIN_OPTION_MAX_LENGTH = 2048
const CALLBACK_MAX_LENGTH = 8192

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

export const ConfigComment = v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(
    CONFIG_COMMENT_MAX_LENGTH,
    `メモは${count(CONFIG_COMMENT_MAX_LENGTH)}文字以内にしてください`,
  ),
)

export const SettingsJson = v.pipe(
  v.string(),
  v.maxLength(
    SETTINGS_JSON_MAX_LENGTH,
    `設定は${count(SETTINGS_JSON_MAX_LENGTH)}文字以内にしてください`,
  ),
  v.parseJson(undefined, (issue) => `JSON として読めません: ${issue.received}`),
  v.custom<AgentSettings>(isRecord, '設定は JSON のオブジェクト（{ … }）にしてください'),
)

export const Provider = v.pipe(
  v.string(),
  v.trim(),
  v.regex(
    /^[a-z][a-z0-9-]{0,63}$/u,
    '提供元は英小文字で始めて、英小文字、数字、ハイフンの64文字以内にしてください',
  ),
)

export const Secret = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(SECRET_MIN_LENGTH, `キーは${SECRET_MIN_LENGTH}文字以上にしてください`),
  v.maxLength(SECRET_MAX_LENGTH, `キーは${count(SECRET_MAX_LENGTH)}文字以内にしてください`),
)

export const LoginOption = v.pipe(
  v.string(),
  v.maxLength(LOGIN_OPTION_MAX_LENGTH, `${count(LOGIN_OPTION_MAX_LENGTH)}文字以内にしてください`),
)

export const CallbackInput = v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(CALLBACK_MAX_LENGTH, `${count(CALLBACK_MAX_LENGTH)}文字以内にしてください`),
)
