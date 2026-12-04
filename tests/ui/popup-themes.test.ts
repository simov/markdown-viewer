/**
 * The popup's theme list has to come from the **single source of truth** (`themeSpecs`).
 *
 * ## Why this test exists
 *
 * `popup/index.js` used to carry a hand-copied array of themes (30 plus `custom`), while
 * `src/shared/theme-specs.ts` had grown to 35 — the five themes cleanrmd v0.2.0 added
 * (`basic` / `bolt` / `mvp` / `neat` / `classlesscss`) were packaged into the artifact but
 * **not one of them could be selected in the dropdown**.
 *
 * The build-time assertion only compared "artifact ↔ `themeSpecs`", nobody compared
 * "UI ↔ `themeSpecs`", so the hole survived until the final review.
 *
 * These two assertions pin the UI to `themeSpecs`:
 * 1. the popup's source must **not contain a single theme name** — the list can only come
 *    from the background;
 * 2. the list the background sends to the popup must be **identical** to `uiThemeList`.
 */
import {expect, test} from 'bun:test'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {themeSpecs, uiThemeList} from '../../src/shared/theme-specs'
import {paths} from '../../build/lib/paths'

/** The popup source (the options page shares the same `Popup()` object). */
async function popupSource(): Promise<string> {
  return readFile(resolve(paths.root, 'popup', 'index.js'), 'utf8')
}

/** Every single- or double-quoted string literal in the source. */
function stringLiterals(source: string): string[] {
  return [
    ...[...source.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]),
    ...[...source.matchAll(/"([^"\n]*)"/g)].map((match) => match[1]),
  ]
}

test('the popup source contains no theme name at all', async () => {
  const source = await popupSource()
  const hardCoded = stringLiterals(source).filter((literal) =>
    Object.hasOwn(themeSpecs, literal),
  )
  // An empty array = no theme name is hard-coded in the UI.
  expect(hardCoded).toEqual([])
})

test('the popup uses the theme list sent by the background', async () => {
  const source = await popupSource()
  // The list comes from the background's `popup` reply (`res.themeList`).
  expect(source).toContain('themeList')
  expect(source).toContain('res.themeList')
})

test('the background popup reply carries the complete theme list', async () => {
  // This is also asserted in tests/background/messages.test.ts (against the real message
  // handler); here it pins once more that the **contents** of the list are exactly the keys
  // of themeSpecs, so both sides line up.
  expect(uiThemeList.slice(0, -1)).toEqual(Object.keys(themeSpecs))
})
