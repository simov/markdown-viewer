/**
 * `_locales` consistency check.
 *
 * ## Why this has to happen at build time
 *
 * Browsers are silent about missing messages: `chrome.i18n.getMessage` returns an
 * empty string for an unknown key. A missing translation therefore shows up as a
 * blank label in the UI and as a green build — exactly the kind of silent failure
 * this project keeps running into.
 *
 * So two things become build errors:
 *
 * 1. **The key sets must match exactly.** A key that exists in `en` but not in
 *    `zh_CN` (or the other way round) throws, and the message names the keys.
 * 2. **Every entry must have a non-empty `message`.** `{"message": ""}` parses
 *    fine and still renders as nothing.
 *
 * `en` is the reference locale (the manifest's `default_locale`).
 */
import {readdir, readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {paths} from './paths'

/** The reference locale — the manifest's `default_locale` must point at it. */
export const BASE_LOCALE = 'en'

/** Locales that must exist. Adding one means changing this list and `_locales/`. */
export const REQUIRED_LOCALES = ['en', 'zh_CN'] as const

/** One message. `description` is for translators and is optional. */
export type LocaleEntry = {
  message?: unknown
  description?: unknown
}

export type LocaleMessages = Record<string, LocaleEntry>

/** Read one `messages.json`. A missing file or invalid JSON throws. */
export async function readLocale(dir: string, locale: string): Promise<LocaleMessages> {
  const file = join(dir, locale, 'messages.json')
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (err) {
    throw new Error(`i18n: cannot read ${file} (${(err as Error).message})`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`i18n: ${file} is not valid JSON (${(err as Error).message})`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`i18n: the top level of ${file} must be an object`)
  }
  return parsed as LocaleMessages
}

/**
 * Compare two message tables. A key set mismatch, or an empty `message`, throws.
 *
 * The error has to name the key — "zh_CN is missing a message" is not actionable.
 */
export function assertLocaleParity(
  base: LocaleMessages,
  other: LocaleMessages,
  otherName: string,
): void {
  const baseKeys = Object.keys(base)
  const otherKeys = Object.keys(other)

  const missing = baseKeys.filter((key) => !(key in other))
  const extra = otherKeys.filter((key) => !(key in base))

  if (missing.length > 0) {
    throw new Error(
      `i18n: ${otherName}/messages.json is missing ${missing.length} message(s): ${missing.join(', ')}`,
    )
  }
  if (extra.length > 0) {
    throw new Error(
      `i18n: ${otherName}/messages.json has ${extra.length} extra message(s) that ` +
        `${BASE_LOCALE} does not have: ${extra.join(', ')}`,
    )
  }

  for (const locale of [base, other]) {
    const name = locale === base ? BASE_LOCALE : otherName
    for (const [key, entry] of Object.entries(locale)) {
      if (typeof entry?.message !== 'string' || entry.message.trim() === '') {
        throw new Error(`i18n: "${key}" in ${name}/messages.json has no non-empty message`)
      }
    }
  }
}

/**
 * Check the `_locales` directory at the repository root.
 *
 * `dir` defaults to `<repo>/_locales`; tests pass a temporary directory.
 */
export async function assertLocales(dir = resolve(paths.root, '_locales')): Promise<void> {
  // Which locales exist — catches a directory that was created but not listed
  // in `REQUIRED_LOCALES`.
  let present: string[]
  try {
    present = (await readdir(dir, {withFileTypes: true}))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch (err) {
    throw new Error(`i18n: cannot read ${dir} (${(err as Error).message})`)
  }

  for (const locale of REQUIRED_LOCALES) {
    if (!present.includes(locale)) {
      throw new Error(`i18n: missing _locales/${locale} (present: ${present.join(', ')})`)
    }
  }

  const base = await readLocale(dir, BASE_LOCALE)
  if (Object.keys(base).length === 0) {
    throw new Error(`i18n: ${BASE_LOCALE}/messages.json is empty`)
  }
  for (const locale of REQUIRED_LOCALES) {
    if (locale === BASE_LOCALE) continue
    assertLocaleParity(base, await readLocale(dir, locale), locale)
  }
}
