import {afterEach, expect, test} from 'bun:test'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {BASE_LOCALE, assertLocaleParity, assertLocales, readLocale} from '../../build/lib/i18n'
import {compilerSpecs} from '../../src/shared/compiler-specs'

const temps: string[] = []

afterEach(async () => {
  while (temps.length) await rm(temps.pop()!, {recursive: true, force: true})
})

/** Build a temporary `_locales` directory. */
async function localeDir(locales: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mdv-i18n-'))
  temps.push(dir)
  for (const [locale, messages] of Object.entries(locales)) {
    await mkdir(join(dir, locale), {recursive: true})
    await writeFile(join(dir, locale, 'messages.json'), JSON.stringify(messages, null, 2))
  }
  return dir
}

test('the _locales in the repository are consistent (same key set, non-empty messages)', async () => {
  // This is the real guard: one untranslated message fails the build.
  await assertLocales()
})

test('both languages have exactly the same key set', async () => {
  const dir = join(import.meta.dir, '..', '..', '_locales')
  const en = await readLocale(dir, 'en')
  const zh = await readLocale(dir, 'zh_CN')
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  // The base locale must be the one `default_locale` points at in the manifest.
  expect(BASE_LOCALE).toBe('en')
})

test('a missing message throws and names the one at fault', async () => {
  const dir = await localeDir({
    en: {a: {message: 'A'}, b: {message: 'B'}},
    zh_CN: {a: {message: 'zh-A'}},
  })

  // The error message must be directly actionable — "a message is missing" is useless.
  await expect(assertLocales(dir)).rejects.toThrow(/b/)
})

test('an extra message throws too (both languages must be added together)', async () => {
  const dir = await localeDir({
    en: {a: {message: 'A'}},
    zh_CN: {a: {message: 'zh-A'}, b: {message: 'zh-B'}},
  })

  await expect(assertLocales(dir)).rejects.toThrow(/extra message/)
})

test('an empty message throws (the UI would show a blank)', async () => {
  // `{"message": ""}` parses as JSON, but `getMessage` returns an empty string and the UI
  // shows a blank — harder to diagnose than a missing key.
  const dir = await localeDir({
    en: {a: {message: 'A'}},
    zh_CN: {a: {message: '   '}},
  })

  await expect(assertLocales(dir)).rejects.toThrow(/"a"/)
})

test('a missing locale directory throws', async () => {
  const dir = await localeDir({en: {a: {message: 'A'}}})

  await expect(assertLocales(dir)).rejects.toThrow(/zh_CN/)
})

test('an unreadable file / invalid JSON gives a readable error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mdv-i18n-'))
  temps.push(dir)
  await mkdir(join(dir, 'en'), {recursive: true})
  await writeFile(join(dir, 'en', 'messages.json'), '{ not json')

  await expect(readLocale(dir, 'en')).rejects.toThrow(/not valid JSON/)
  await expect(readLocale(dir, 'zh_CN')).rejects.toThrow(/cannot read/)
})

test('the parity check works both ways', () => {
  // Test the low-level function directly: en has b, zh does not → throws; the other way
  // round throws too.
  expect(() => assertLocaleParity({a: {message: 'A'}, b: {message: 'B'}}, {a: {message: 'zh-A'}}, 'zh_CN'))
    .toThrow(/missing/)
  expect(() => assertLocaleParity({a: {message: 'A'}}, {a: {message: 'zh-A'}, c: {message: 'zh-C'}}, 'zh_CN'))
    .toThrow(/extra message/)
})

test('the compiler option description keys exist in both languages', async () => {
  // `compilerSpecs.description` holds keys; only the UI layer calls `t()`.
  // This guarantees that every key written in specs really has a message — otherwise the
  // tooltip shows the key itself.
  const dir = join(import.meta.dir, '..', '..', '_locales')
  const en = await readLocale(dir, 'en')
  const zh = await readLocale(dir, 'zh_CN')

  const keys = Object.values(compilerSpecs).flatMap((spec) => Object.values(spec.description))
  expect(keys.length).toBeGreaterThan(20)
  for (const key of keys) {
    expect(en[key]?.message).toBeTruthy()
    expect(zh[key]?.message).toBeTruthy()
  }
})
