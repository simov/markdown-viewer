/**
 * The storage migration chain: v3.6 → v6.0.
 *
 * Pure functions — the object passed in is modified in place and returned; no `chrome.*`
 * API, no file access, no network (which is why it is unit testable).
 *
 * The historical steps are ported from the old `background/storage.js`
 * (`md.storage.migrations`); the conditions and assignments are kept verbatim. The
 * v5.3 → v6.0 step is new in this rewrite.
 */

/** The old default match: case sensitive. */
export const OLD_DEFAULT_MATCH = '\\.(?:markdown|mdown|mkdn|md|mkd|mdwn|mdtxt|mdtext|text)(?:#.*|\\?.*)?$'

/** The new default match: case insensitive. */
export const NEW_DEFAULT_MATCH = '(?i)\\.(?:markdown|mdown|mkdn|md|mkd|mdwn|mdtxt|mdtext|text)(?:#.*|\\?.*)?$'

/**
 * The compilers removed in v6.0.
 *
 * Their option objects are deleted by the migration — and **`state.compiler` has to be
 * fixed along with them**: left alone, `buildHtml` throws "no compiler available:
 * commonmark", `boot()` rejects and the page shows nothing but the raw markdown
 * (spec A1: never break a user's configuration).
 */
export const REMOVED_COMPILERS = ['commonmark', 'remarkable', 'showdown'] as const

/** What to fall back to when the configured compiler is gone. */
export const DEFAULT_COMPILER = 'markdown-it'

export function migrate(state: Record<string, any>): Record<string, any> {
  // v3.6 -> v3.7
  // `typeof null === 'object'`, so `typeof` alone is not enough: when
  // `origins['file://']` is null the assignment below throws a TypeError and takes the
  // whole migration down. Read it first, check for null, then assign — the same way the
  // two origin loops further down treat incomplete entries (skip, not fatal).
  //
  // **Only entries that are not yet in the v5.1 shape get `csp`.**
  // The migration runs once inside `init()`, and again on every `storage.onChanged`.
  // Assigning unconditionally adds `csp` back on the second pass — and the
  // v5.0 -> v5.1 step below only runs while `state.header` is not null, so a migrated
  // entry ends up with a key nobody reads, which the next full write stores back into the
  // user's storage.
  // The criterion matches the v4.0 -> v5.0 step below: v5.1 introduced `header`, so
  // "has a header" means "already in the new shape".
  const fileOrigin = state.origins?.['file://']
  if (fileOrigin && typeof fileOrigin === 'object' && fileOrigin.header === undefined) {
    fileOrigin.csp = false
  }
  if (typeof state.theme === 'string') {
    // Older versions split the theme into {name, url}, with the url coming from
    // `chrome.runtime.getURL`. This module is pure and does not touch `chrome.*` — and
    // that url is dropped in the very next step anyway (v3.9 -> v4.0 turns the object back
    // into a name), so the end result is the same.
    state.theme = {name: state.theme}
  }
  if (state.themes === undefined) {
    state.themes = []
  }
  if (state.marked?.tables !== undefined) {
    delete state.marked.tables
  }

  // v3.9 -> v4.0
  if (state.remark?.commonmark !== undefined) {
    delete state.remark.commonmark
  }
  if (state.remark?.pedantic !== undefined) {
    delete state.remark.pedantic
  }
  if (state.content && state.content.mermaid === undefined) {
    state.content.mermaid = false
  }
  if (state.themes === undefined || state.themes instanceof Array) {
    state.themes = {wide: false}
  }
  if (typeof state.theme === 'object') {
    state.theme = state.theme.name
  }

  // v4.0 -> v5.0
  Object.keys(state.origins ?? {}).forEach((origin) => {
    const entry = state.origins[origin]
    if (!entry || typeof entry !== 'object') {
      // Skip incomplete entries so the whole migration does not die.
      //
      // **Non-object entries (strings) have to be skipped too**: before v3.5
      // `origins[x]` held the match regexp as a **string** (the v3.4 -> v3.5 step turned
      // it into an object, but that step was deleted upstream while developing v3.7 —
      // commit b86e456, 2019-01). Assigning a property on a string throws a TypeError in
      // strict mode (this module is an ES module) and would take the whole migration
      // down — the old `background/storage.js` was sloppy mode, where the assignment is
      // silently ignored, which is why the old code did not crash. Neither does this.
      return
    }
    // Only entries **not yet in the v5.1 shape** get the defaults.
    //
    // This step has to be idempotent: the migration runs once in `init()` and again on
    // every background `storage.onChanged`. Assigned unconditionally, the second pass
    // adds `csp` / `encoding` back — and the v5.0 -> v5.1 step below only deletes them,
    // and only while `state.header` is not null, so a migrated entry ends up with two
    // keys nobody reads, which the next full write stores back.
    //
    // v5.1 introduced `header` / `path`, so "has a header" means "already in the new
    // shape".
    if (entry.header === undefined) {
      entry.csp = false
      entry.encoding = ''
    }
  })
  if (state.marked?.smartLists !== undefined) {
    delete state.marked.smartLists
  }
  if (state.content && state.content.syntax === undefined) {
    state.content.syntax = true
  }
  if (state.themes?.wide !== undefined) {
    if (state.themes.wide) {
      state.themes.width = 'full'
    }
    delete state.themes.wide
  }
  if (state.icon === undefined) {
    state.icon = false
  }
  if (state.remark?.footnotes !== undefined) {
    delete state.remark.footnotes
  }

  // v5.0 -> v5.1
  if (state.header !== null) {
    Object.keys(state.origins ?? {}).forEach((origin) => {
      const entry = state.origins[origin]
      if (!entry || typeof entry !== 'object') {
        // Skip incomplete entries (same as above: a non-object cannot take properties).
        return
      }
      entry.header = true
      entry.path = true
      delete entry.csp
      delete entry.encoding
    })
    state.header = null
  }
  if (state.content?.scroll !== undefined) {
    delete state.content.scroll
  }
  if (state.settings === undefined) {
    state.settings = {
      icon: state.icon === true ? 'light' : 'dark',
      theme: 'light'
    }
  }

  // v5.1 -> v5.2
  if (state['markdown-it']?.abbr === undefined) {
    const markdownIt = state['markdown-it'] ?? (state['markdown-it'] = {})
    Object.assign(markdownIt, {
      abbr: false,
      attrs: false,
      cjk: false,
      deflist: false,
      footnote: false,
      ins: false,
      mark: false,
      sub: false,
      sup: false,
      tasklists: false,
    })
  }
  if (state.marked?.linkify === undefined) {
    const marked = state.marked ?? (state.marked = {})
    Object.assign(marked, {
      linkify: true,
    })
    delete marked.sanitize
  }

  // v5.2 -> v5.3
  if (state.custom === undefined) {
    state.custom = {
      theme: '',
      color: 'auto'
    }
  }

  // v5.3 -> v6.0
  // The three removed compilers.
  delete state.commonmark
  delete state.remarkable
  delete state.showdown
  // **`state.compiler` may still point at one of them** — the option object is gone but
  // the name is not. That makes `buildHtml` throw "no compiler available: commonmark",
  // `boot()` rejects, and the page shows nothing but the raw markdown (spec A1: never
  // break a configuration the user already has). Fall back to the default compiler.
  if (REMOVED_COMPILERS.includes(state.compiler)) {
    state.compiler = DEFAULT_COMPILER
  }
  // `state.remark.sanitize` is kept: remark-html 16 still supports it with the same
  // semantics as before.
  // The default match becomes the case-insensitive one — only entries **identical** to
  // the old default are rewritten; a match the user wrote is never touched.
  Object.keys(state.origins ?? {}).forEach((origin) => {
    const entry = state.origins[origin]
    if (entry?.match === OLD_DEFAULT_MATCH) {
      entry.match = NEW_DEFAULT_MATCH
    }
  })
  // The top-level `state.match` is another copy of the old default match:
  // `options/origins.js` uses it as the template for "add an origin" and the background
  // writes **that** one (when the user changed the top-level match, a new origin uses the
  // user's version) — the two have to agree, otherwise the template the UI shows and the
  // value actually stored differ.
  // Again only when it is identical to the old default; a top-level match the user edited
  // is never touched.
  if (state.match === OLD_DEFAULT_MATCH) {
    state.match = NEW_DEFAULT_MATCH
  }

  return state
}
