import {expect, test} from 'bun:test'
import {decodeBuffer} from '../../src/shared/decode'

/** Turn a string into bytes for the given encoding (latin1 has to be built by hand) */
const bytes = (...values: number[]): ArrayBuffer => Uint8Array.from(values).buffer

const utf8 = (text: string): ArrayBuffer => new TextEncoder().encode(text).slice().buffer

const utf16le = (text: string): ArrayBuffer => {
  const out = new Uint8Array(2 + text.length * 2)
  out[0] = 0xff
  out[1] = 0xfe
  for (let i = 0; i < text.length; i++) {
    out[2 + i * 2] = text.charCodeAt(i) & 0xff
    out[3 + i * 2] = text.charCodeAt(i) >> 8
  }
  return out.buffer
}

test('decodes as UTF-8 when there is no charset', () => {
  const text = 'héllo—dash'
  expect(decodeBuffer(utf8(text), null)).toBe(text)
  expect(decodeBuffer(utf8(text), 'text/markdown')).toBe(text)
})

test('decodes as UTF-8 when utf-8 is declared', () => {
  const text = 'héllo—dash'
  expect(decodeBuffer(utf8(text), 'text/markdown; charset=utf-8')).toBe(text)
})

test('decodes as latin1 when latin1 is declared', () => {
  // the latin1 bytes of 'café': 63 61 66 e9
  const buf = bytes(0x63, 0x61, 0x66, 0xe9)
  expect(decodeBuffer(buf, 'text/markdown; charset=iso-8859-1')).toBe('café')
})

test('a UTF-8 BOM is stripped', () => {
  const buf = bytes(0xef, 0xbb, 0xbf, ...new TextEncoder().encode('body'))
  expect(decodeBuffer(buf, 'text/markdown')).toBe('body')
})

test('a UTF-16LE BOM decodes as UTF-16LE', () => {
  expect(decodeBuffer(utf16le('body'), 'text/markdown')).toBe('body')
})

test('an unknown encoding name falls back to utf-8 without throwing', () => {
  const text = 'héllo'
  expect(decodeBuffer(utf8(text), 'text/markdown; charset=not-a-charset')).toBe(text)
})
