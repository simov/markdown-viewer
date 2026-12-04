import {expect, test} from 'bun:test'
import {migrate, NEW_DEFAULT_MATCH, OLD_DEFAULT_MATCH} from '../../src/shared/storage-migrations'

/** A "current version" state (every pre-migration input is derived from it) */
const base = (): Record<string, any> => ({
  theme: 'github',
  compiler: 'markdown-it',
  raw: false,
  match: OLD_DEFAULT_MATCH,
  themes: {width: 'auto'},
  content: {
    autoreload: false, emoji: false, mathjax: false, mermaid: false, syntax: true, toc: false,
  },
  origins: {
    'file://': {header: true, path: true, match: OLD_DEFAULT_MATCH},
  },
  settings: {icon: 'default', theme: 'light'},
  custom: {theme: '', color: 'auto'},
  'markdown-it': {
    breaks: false, html: true, linkify: true, typographer: false, xhtmlOut: false,
    langPrefix: 'language-', quotes: '“”‘’',
    abbr: false, attrs: false, cjk: false, deflist: false, footnote: false,
    ins: false, mark: false, sub: false, sup: false, tasklists: false,
  },
  marked: {breaks: false, gfm: true, pedantic: false, linkify: true, smartypants: false},
  remark: {breaks: false, gfm: true, sanitize: false},
})

test('a v3.6 shape migrates to the current version', () => {
  const state: Record<string, any> = {
    ...base(),
    theme: 'github',
    themes: undefined,
    content: {emoji: false, mathjax: false, syntax: true, toc: false},
    origins: {'file://': {header: true, path: true, match: OLD_DEFAULT_MATCH, csp: true}},
    marked: {breaks: false, gfm: true, pedantic: false, tables: true},
    remark: {breaks: false, gfm: true, commonmark: true, pedantic: true},
  }

  migrate(state)

  expect(state.origins['file://'].csp).toBeUndefined()
  expect(state.marked.tables).toBeUndefined()
  expect(state.remark.commonmark).toBeUndefined()
  expect(state.remark.pedantic).toBeUndefined()
})

test('a v4.0 shape migrates to the current version', () => {
  const state: Record<string, any> = {
    ...base(),
    marked: {breaks: false, gfm: true, pedantic: false, smartLists: true},
  }

  migrate(state)

  expect(state.marked.smartLists).toBeUndefined()
})

test('a v5.0 shape migrates to the current version', () => {
  const state: Record<string, any> = base()
  delete state.settings
  state.icon = true

  migrate(state)

  expect(state.settings).toBeDefined()
})

test('the dead compiler configurations are removed', () => {
  const state: Record<string, any> = {
    ...base(),
    commonmark: {html: true, linkify: true, typographer: true},
    remarkable: {html: true, linkify: true, typographer: true},
    showdown: {emoji: true, tables: true},
  }

  expect(migrate(state)).toBe(state)

  expect(state.commonmark).toBeUndefined()
  expect(state.remarkable).toBeUndefined()
  expect(state.showdown).toBeUndefined()
})

test('a state.compiler pointing at a removed compiler is fixed back to the default compiler', () => {
  // Spec A1 (never break a configuration the user already has): the user picked commonmark,
  // and that compiler is gone after the upgrade — but the page must **not** show nothing but
  // raw markdown from then on. Keeping `compiler: 'commonmark'` makes buildHtml throw
  // "no compiler available: commonmark", boot() rejects, and the page is blank.
  for (const compiler of ['commonmark', 'remarkable', 'showdown']) {
    const state: Record<string, any> = {
      ...base(),
      compiler,
      commonmark: {html: true},
    }

    migrate(state)

    expect(state.compiler).toBe('markdown-it')
  }
})

test('a state.compiler pointing at a compiler that still exists is left alone', () => {
  for (const compiler of ['markdown-it', 'marked', 'remark']) {
    const state: Record<string, any> = {...base(), compiler}

    migrate(state)

    expect(state.compiler).toBe(compiler)
  }
})

test("remark's sanitize is kept", () => {
  const state: Record<string, any> = base()
  state.remark.sanitize = true

  migrate(state)

  expect(state.remark.sanitize).toBe(true)
})

test('the old default match is swapped for the new one', () => {
  const state: Record<string, any> = base()

  migrate(state)

  expect(state.origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
})

test('a user-written match is not changed', () => {
  const state: Record<string, any> = base()
  state.origins['x'] = {header: true, path: true, match: '\\.foo$'}

  migrate(state)

  expect(state.origins['x'].match).toBe('\\.foo$')
})

test('a top-level state.match holding the old default is swapped for the new one', () => {
  const state: Record<string, any> = base()

  migrate(state)

  expect(state.match).toBe(NEW_DEFAULT_MATCH)
})

test('a user-written top-level state.match is not changed', () => {
  const state: Record<string, any> = base()
  state.match = '\\.foo$'

  migrate(state)

  expect(state.match).toBe('\\.foo$')
})

test('null / undefined entries under origins do not make the migration crash', () => {
  const state: Record<string, any> = base()
  state.origins['broken'] = null
  state.origins['missing'] = undefined

  expect(() => migrate(state)).not.toThrow()

  expect(state.origins['broken']).toBeNull()
  expect(state.origins['missing']).toBeUndefined()
  // The other origins are unaffected
  expect(state.origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
})

test('a null origins["file://"] does not make the migration crash', () => {
  const state: Record<string, any> = base()
  state.origins['file://'] = null
  state.origins['https://example.com'] = {header: true, path: true, match: OLD_DEFAULT_MATCH}

  expect(() => migrate(state)).not.toThrow()

  // The null entry is left as-is: no csp written, no match changed
  expect(state.origins['file://']).toBeNull()
  // The other origin migrates as usual
  expect(state.origins['https://example.com'].match).toBe(NEW_DEFAULT_MATCH)
})

test('the other fields of origins are not damaged', () => {
  const state: Record<string, any> = base()

  migrate(state)

  expect(state.origins['file://'].header).toBe(true)
  expect(state.origins['file://'].path).toBe(true)
})

test('the theme shape is preserved', () => {
  const state: Record<string, any> = base()

  migrate(state)

  expect(typeof state.theme).toBe('string')
  expect(state.theme).toBe('github')
})

// ---------------------------------------------------------------------------
// Idempotence: migrate() runs once inside init(), and again on every
// storage.onChanged. The second run must not damage the first run's result.
// ---------------------------------------------------------------------------

test('the migration is idempotent: running it twice gives the same result as once', () => {
  const state: Record<string, any> = base()

  migrate(state)
  const once = JSON.stringify(state)
  migrate(state)
  const twice = JSON.stringify(state)

  expect(twice).toBe(once)
})

test('a second run does not add csp back onto an origins entry', () => {
  // The v3.6 -> v3.7 step fills in `csp = false` for file://; v5.0 -> v5.1 deletes it.
  // If the filling step assigned unconditionally, the second migration would add `csp` back —
  // a key nobody reads, which the next full write stores back into the user's storage.
  const state: Record<string, any> = base()

  migrate(state)
  expect(state.origins['file://'].csp).toBeUndefined()

  migrate(state)
  expect(state.origins['file://'].csp).toBeUndefined()
})

test('a third run does not add csp back either', () => {
  const state: Record<string, any> = base()

  migrate(state)
  migrate(state)
  migrate(state)

  expect(state.origins['file://'].csp).toBeUndefined()
})

// ---------------------------------------------------------------------------
// Real historical shapes: checked against the historical defaults in git, not
// against a shape invented from memory.
// ---------------------------------------------------------------------------

test('a v3.6 shape (the defaults at git b86e456) migrates to the current version', () => {
  // In v3.6 origins['file://'] is an object, there is a top-level header, content has scroll,
  // marked has tables and remark has yaml.
  const state: Record<string, any> = {
    theme: 'github',
    compiler: 'marked',
    raw: false,
    header: true,
    match: OLD_DEFAULT_MATCH,
    content: {emoji: false, scroll: true, toc: false, mathjax: false, autoreload: false},
    origins: {'file://': {match: OLD_DEFAULT_MATCH, csp: false, encoding: ''}},
    marked: {breaks: false, gfm: true, pedantic: false, tables: true},
    remark: {breaks: false, gfm: true, yaml: true},
    'markdown-it': {html: true, linkify: true, typographer: true, quotes: '“”‘’'},
  }

  migrate(state)

  // The v5.0 -> v5.1 shape: header / path present, csp / encoding gone
  expect(state.origins['file://'].header).toBe(true)
  expect(state.origins['file://'].path).toBe(true)
  expect(state.origins['file://'].csp).toBeUndefined()
  expect(state.origins['file://'].encoding).toBeUndefined()
  // v3.9 -> v4.0 removed content.scroll
  expect(state.content.scroll).toBeUndefined()
  // v3.6 -> v3.7 removed marked.tables
  expect(state.marked.tables).toBeUndefined()
  // The default match becomes the new one (both at the top level and under origins)
  expect(state.match).toBe(NEW_DEFAULT_MATCH)
  expect(state.origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
  // The top-level header is zeroed (the marker of v5.0 -> v5.1)
  expect(state.header).toBeNull()
})

test('a pre-v3.4 shape (origins holding strings) does not make the migration crash', () => {
  // Before v3.5 origins['file://'] held the match regexp as a **string**.
  // Assigning a property on a string throws a TypeError in strict mode (this module is an ES
  // module) and would take the whole migration down — which would reject init() and kill the
  // entire background. The old background/storage.js was sloppy mode, where the assignment is
  // silently ignored.
  const state: Record<string, any> = {
    theme: 'github',
    compiler: 'marked',
    raw: false,
    header: true,
    csp: false,
    match: OLD_DEFAULT_MATCH,
    content: {emoji: false, scroll: true, toc: false, mathjax: false},
    origins: {'file://': OLD_DEFAULT_MATCH},
    marked: {breaks: false, gfm: true, pedantic: false},
    remark: {breaks: false, gfm: true},
    'markdown-it': {html: true, linkify: true, typographer: true, quotes: '“”‘’'},
  }

  expect(() => migrate(state)).not.toThrow()

  // The entry is left as-is (no crash, not reshaped into something else)
  expect(state.origins['file://']).toBe(OLD_DEFAULT_MATCH)
})
