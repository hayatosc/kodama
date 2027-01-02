import * as v from 'valibot'
import { describe, expect, it } from 'vite-plus/test'
import { issueOf } from '#shared/lib/validation.js'
import {
  ConfigComment,
  DisplayName,
  isSlug,
  LoginOption,
  Provider,
  Secret,
  SettingsJson,
  Slug,
} from './inputs.js'

describe('slugs', () => {
  it('accepts what AgentService accepts', () => {
    for (const slug of [
      'research',
      '123-bot',
      '9lives',
      'a'.repeat(48),
      '00000000-0000-0000-0000-000000000001',
    ])
      expect(isSlug(slug)).toBe(true)
    for (const slug of [
      '',
      'Upper',
      'a'.repeat(49),
      'under_score',
      '019abf00-0000-7000-8000-000000000001',
      '00000000-0000-0000-0000-000000000000',
    ])
      expect(isSlug(slug)).toBe(false)
  })

  it('trims before checking and explains a rejected slug', () => {
    expect(v.parse(Slug, '  research ')).toBe('research')
    expect(issueOf(Slug, 'Upper')).toContain('英小文字')
  })
})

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
    expect(issueOf(DisplayName, ' Research ')).toBeUndefined()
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
