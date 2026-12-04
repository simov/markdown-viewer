import {expect, test} from 'bun:test'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {themeSpecs, uiThemeList} from '../../src/shared/theme-specs'

test('compilerSpecs covers the three compilers', () => {
  expect(Object.keys(compilerSpecs).sort()).toEqual(['markdown-it', 'marked', 'remark'])
})

test('every compiler has name / defaults / description', () => {
  for (const [key, spec] of Object.entries(compilerSpecs)) {
    expect(spec.name).toBe(key)
    expect(Object.keys(spec.defaults).length).toBeGreaterThan(0)
    // description is a subset of defaults (langPrefix / quotes have never had a description)
    for (const option of Object.keys(spec.description)) {
      expect(Object.keys(spec.defaults)).toContain(option)
    }
  }
})

test("markdown-it's footnote default is on", () => {
  expect(compilerSpecs['markdown-it'].defaults.footnote).toBe(true)
})

test("markdown-it's seven base options and eleven plugin switches are all there", () => {
  expect(Object.keys(compilerSpecs['markdown-it'].defaults).sort()).toEqual([
    'abbr', 'alerts', 'attrs', 'breaks', 'cjk', 'deflist', 'footnote', 'html',
    'ins', 'langPrefix', 'linkify', 'mark', 'quotes', 'sub', 'sup',
    'tasklists', 'typographer', 'xhtmlOut',
  ])
})

test("marked's defaults are breaks / gfm / pedantic / footnote / linkify / smartypants / alerts", () => {
  expect(Object.keys(compilerSpecs.marked.defaults).sort()).toEqual([
    'alerts', 'breaks', 'footnote', 'gfm', 'linkify', 'pedantic', 'smartypants',
  ])
})

test("marked's footnote default is on and it has its own description", () => {
  // marked@18 has no footnote support of its own; marked-footnote provides it. It gets its
  // own switch so turning footnotes off does not mean turning GFM off as well (GFM also
  // covers tables and strikethrough).
  expect(compilerSpecs.marked.defaults.footnote).toBe(true)
  expect(compilerSpecs.marked.description.footnote).toBeTruthy()
})

test("remark's defaults keep sanitize", () => {
  expect(Object.keys(compilerSpecs.remark.defaults).sort()).toEqual([
    'alerts', 'breaks', 'gfm', 'sanitize',
  ])
  expect(compilerSpecs.remark.defaults.sanitize).toBe(false)
  // The value of `description` is an i18n message key, not the text itself (see the note in
  // compiler-specs.ts). "This key exists in both languages" is guaranteed by
  // tests/build/i18n.test.ts.
  expect(compilerSpecs.remark.description.sanitize).toBe('compiler_remark_sanitize')
})

test('all three compilers have an alerts switch, on by default', () => {
  // alerts only take effect under the github themes (see src/content/main.ts), but the switch
  // itself exists for all three compilers and defaults to on.
  for (const name of ['markdown-it', 'marked', 'remark']) {
    expect(compilerSpecs[name].defaults.alerts).toBe(true)
    expect(compilerSpecs[name].description.alerts).toBeTruthy()
  }
})

test('themeSpecs contains only real themes', () => {
  // The 30 original themes plus the 5 cleanrmd v0.2.0 added (basic / bolt / mvp / neat /
  // classlesscss). The count is exact: one too many or too few and the theme list no longer
  // matches the artifact.
  expect(Object.keys(themeSpecs).length).toBe(35)
  expect(themeSpecs.custom).toBeUndefined()
})

test('compilerSpecs and themeSpecs are frozen (an accidental write fails instead of quietly changing shared state)', () => {
  expect(Object.isFrozen(compilerSpecs)).toBe(true)
  expect(Object.isFrozen(compilerSpecs['markdown-it'])).toBe(true)
  expect(Object.isFrozen(compilerSpecs['markdown-it'].defaults)).toBe(true)
  expect(Object.isFrozen(compilerSpecs['markdown-it'].description)).toBe(true)
  expect(Object.isFrozen(themeSpecs)).toBe(true)
  expect(Object.isFrozen(themeSpecs.github)).toBe(true)
})

test('every theme has a matching css file name and a valid light/dark mode', () => {
  for (const [name, spec] of Object.entries(themeSpecs)) {
    expect(spec.file).toBe(name + '.css')
    expect(['light', 'dark', 'auto']).toContain(spec.color)
  }
})

test('the UI theme list is exactly all keys of themeSpecs plus custom', () => {
  // The UI list can **only** come from themeSpecs. The popup used to carry a hand-copied
  // array missing the 5 themes cleanrmd added — they were packaged into the artifact but
  // could not be selected in the dropdown.
  expect(uiThemeList).toEqual([...Object.keys(themeSpecs), 'custom'])
  // The length is **derived** from themeSpecs, not hard-coded — a hard-coded number would turn
  // "add a theme" into a false alarm that has to be edited by hand, while the toEqual above
  // already pins the contents.
  expect(uiThemeList.length).toBe(Object.keys(themeSpecs).length + 1)
  // The five new themes must be in the list.
  for (const name of ['basic', 'bolt', 'mvp', 'neat', 'classlesscss']) {
    expect(uiThemeList).toContain(name)
  }
  // custom is not a CSS file, but it is the entry point for a custom theme and must be in the
  // list.
  expect(uiThemeList[uiThemeList.length - 1]).toBe('custom')
})

test('the UI theme list is frozen', () => {
  expect(Object.isFrozen(uiThemeList)).toBe(true)
})
