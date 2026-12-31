import * as v from 'valibot'
import { describe, expect, it } from 'vite-plus/test'
import { issueOf } from '#shared/lib/validation.js'
import {
  ConfigComment,
  DisplayName,
  LoginOption,
  Provider,
  Secret,
  SettingsJson,
} from './inputs.js'

describe('settings JSON', () => {
  it('parses an object', () => {
    expect(v.parse(SettingsJson, '{"model":"x"}')).toEqual({ model: 'x' })
  })

  it('explains broken JSON and JSON that is not an object', () => {
    expect(issueOf(SettingsJson, '{"model":')).toContain('JSON として読めません')
    for (const json of ['[]', '1', 'null', '"text"'])
      expect(issueOf(SettingsJson, json)).toBe('設定は JSON のオブジェクト（{ … }）にしてください')
  })
})

describe('field rules', () => {
  it('passes valid values and names the limit when a value breaks it', () => {
    expect(v.parse(DisplayName, ' 研究メモ ')).toBe('研究メモ')
    expect(issueOf(DisplayName, '   ')).toBe('名前を入力してください')
    expect(issueOf(DisplayName, 'a'.repeat(101))).toBe('名前は100文字以内にしてください')
    expect(issueOf(ConfigComment, 'a'.repeat(201))).toBe('メモは200文字以内にしてください')
    expect(issueOf(Provider, 'openai')).toBeUndefined()
    expect(issueOf(Provider, 'OpenAI')).toContain('提供元')
    expect(issueOf(Secret, 'short')).toBe('キーは8文字以上にしてください')
    expect(issueOf(Secret, 'a'.repeat(16_385))).toBe('キーは16,384文字以内にしてください')
    expect(issueOf(LoginOption, 'a'.repeat(2049))).toBe('2,048文字以内にしてください')
  })
})
