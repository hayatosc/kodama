import { describe, expect, test } from 'vite-plus/test'
import { isSendKey } from './send-key.js'

const enter = {
  key: 'Enter',
  keyCode: 13,
  isComposing: false,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
}
const press = (extra: Partial<typeof enter> = {}) => ({ ...enter, ...extra })

describe('isSendKey', () => {
  test('sends with Enter and breaks the line with Shift+Enter', () => {
    expect(isSendKey(press(), false)).toBe(true)
    expect(isSendKey(press({ shiftKey: true }), false)).toBe(false)
    expect(isSendKey(press({ key: 'a' }), false)).toBe(false)
  })

  test('leaves the Enter that confirms a conversion to the input method', () => {
    expect(isSendKey(press({ isComposing: true }), false)).toBe(false)
    expect(isSendKey(press({ keyCode: 229 }), false)).toBe(false)
  })

  test('breaks the line on a touch keyboard unless a modifier is held', () => {
    expect(isSendKey(press(), true)).toBe(false)
    expect(isSendKey(press({ metaKey: true }), true)).toBe(true)
  })
})
