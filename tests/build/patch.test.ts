import {describe, expect, test} from 'bun:test'
import {applyPatch, applyPatchAll} from '../../build/lib/patch'

test('applyPatch throws when the pattern does not match', () => {
  expect(() => applyPatch('hello', 'nope', 'x', 'autoloader')).toThrow(/autoloader/)
})

test('applyPatch replaces when the pattern matches', () => {
  expect(applyPatch('hello world', 'world', 'there', 'x')).toBe('hello there')
})

test('applyPatch throws when the pattern matches more than once', () => {
  const source = 'addScript(getLanguagePath(lang)); addScript(getLanguagePath(lang));'
  expect(() => applyPatch(source, 'addScript(getLanguagePath(lang));', 'X', 'prism autoloader')).toThrow(/prism autoloader/)
})

test('the multiple-match error points at applyPatchAll', () => {
  const source = 'addScript(getLanguagePath(lang)); addScript(getLanguagePath(lang));'
  expect(() => applyPatch(source, 'addScript(getLanguagePath(lang));', 'X', 'prism autoloader')).toThrow(/applyPatchAll/)
})

test('applyPatchAll throws when nothing matches', () => {
  expect(() => applyPatchAll('abc', /zzz/g, 'y', 'mask rule')).toThrow(/mask rule/)
})

test('applyPatch throws on an empty pattern instead of looping forever', () => {
  expect(() => applyPatch('hello', '', 'x', 'empty pattern')).toThrow(/empty pattern/)
})

test('applyPatchAll throws on an empty pattern', () => {
  expect(() => applyPatchAll('abc', /(?:)/g, 'x', 'empty pattern')).toThrow(/empty pattern/)
})

test('applyPatchAll replaces every match', () => {
  expect(applyPatchAll('a b a', /a/g, 'X', 'x')).toBe('X b X')
})
