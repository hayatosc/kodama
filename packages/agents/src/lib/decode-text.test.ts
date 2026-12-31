import { expect, it } from 'vite-plus/test'
import { decodeText } from './decode-text.ts'

it.each([
  ['utf-8', new TextEncoder().encode('\ufeff青木')],
  ['shift_jis', new Uint8Array([0x90, 0xc2, 0x96, 0xd8])],
  ['utf-16le', new Uint8Array([0xff, 0xfe, 0x52, 0x97, 0x28, 0x67])],
  ['utf-16be', new Uint8Array([0xfe, 0xff, 0x97, 0x52, 0x67, 0x28])],
])('reads %s text', (encoding, bytes) => {
  expect(decodeText(bytes)).toEqual({ text: '青木', encoding })
})

it('refuses binary data', () => {
  expect(decodeText(new Uint8Array([65, 0, 66]))).toBeUndefined()
  expect(decodeText(new Uint8Array([0xc3, 0xff]))).toBeUndefined()
})
