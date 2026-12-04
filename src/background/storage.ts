/**
 * The storage layer: read, migrate, fill in defaults, write back.
 *
 * ## The race
 *
 * `chrome.storage.sync.get()` is asynchronous and an MV3 service worker can be torn
 * down and restarted at any moment — until storage resolves, `state.origins` is
 * `undefined` and the detector throws `Cannot read properties of undefined` on the
 * first access (the stack in upstream #288).
 *
 * So `init()` **returns its Promise before `chrome.storage.sync.get()` is even
 * called** (it is not awaited): callers register their listeners synchronously and
 * `await ready` when they handle an event. Waiting is the caller's job; this module
 * only makes it possible.
 *
 * ## Filling in defaults
 *
 * **Per key, never overwriting a stored value.** A boolean option cannot be
 * "deleted" — unchecking it stores `false` — so "the key is missing" can only mean
 * "never configured", and using the default is right. A value the user stored
 * explicitly (even `false`) is never touched. That way a newly introduced option
 * takes effect for every user, without resetting switches the user already tuned.
 */
import {compilerSpecs} from '../shared/compiler-specs'
import {migrate, NEW_DEFAULT_MATCH} from '../shared/storage-migrations'
import {chromeApi} from '../types/chrome'

export type Storage = {
  /** Defaults. Written for a fresh install, and the template for `popup.defaults`. */
  defaults: Record<string, any>
  /** Current state. **Read-only once filled** — the identity is stable, everyone shares it. */
  state: Record<string, any>
  /** read → fill defaults → migrate → write back. Resolves before `get()` returns. */
  init(): Promise<void>
  set(options: Record<string, any>): Promise<void>
}

/**
 * The defaults.
 *
 * `match` uses the **case-insensitive** new default (`(?i)`): it seeds the **top
 * level** `match`, and that top-level value is the template for a newly added origin
 * (`origin.add` uses it, and the options page shows it in the "Path Matching RegExp"
 * field). Migrating only the stored `origins.x.match` and leaving the template alone
 * means a newly added origin falls back to case sensitivity and `.MD` stops working
 * again — upstream #245 fixed only half of it.
 *
 * ## Why every content option but `autoreload` defaults to on
 *
 * A rendered document should look complete without the user having to discover six
 * switches first. `emoji` / `mathjax` / `mermaid` / `syntax` / `toc` are all
 * *additive*: they only change a page that actually contains the matching syntax, so
 * the cost of having them on is a feature that does nothing rather than a page that
 * renders wrong.
 *
 * `autoreload` is the exception, and stays off: it polls the source once per second
 * for as long as the tab is open. That is a continuous cost with no visible benefit
 * on a page nobody is editing, so it has to be an explicit opt-in.
 *
 * ⚠️ **Changing these only affects a fresh install and the "Defaults" button.** The
 * defaults are frozen into storage key by key on first run, and a stored `false` is
 * indistinguishable from "the user turned it off" — so there is deliberately **no
 * migration** here (see the note at the top of this file).
 */
export function defaultState(): Record<string, any> {
  const defaults: Record<string, any> = {
    theme: 'github',
    compiler: 'markdown-it',
    raw: false,
    match: NEW_DEFAULT_MATCH,
    themes: {
      width: 'auto',
    },
    content: {
      autoreload: false,
      emoji: true,
      mathjax: true,
      mermaid: true,
      syntax: true,
      toc: true,
    },
    origins: {
      'file://': {
        header: true,
        path: true,
        match: NEW_DEFAULT_MATCH,
      },
    },
    settings: {
      icon: 'default',
      theme: 'light',
    },
    custom: {
      theme: '',
      color: 'auto',
    },
  }

  for (const [name, spec] of Object.entries(compilerSpecs)) {
    defaults[name] = {...spec.defaults}
  }

  return defaults
}

/**
 * Fill in the compiler defaults, one key at a time.
 *
 * Existing keys are never touched (even when the value is `false`); only **missing**
 * keys get the default. A completely absent compiler block is created from the
 * defaults.
 */
export function fillCompilerDefaults(state: Record<string, any>): void {
  for (const [name, spec] of Object.entries(compilerSpecs)) {
    const current = state[name]
    if (!current || typeof current !== 'object') {
      state[name] = {...spec.defaults}
      continue
    }
    for (const [key, value] of Object.entries(spec.defaults)) {
      if (!(key in current)) {
        current[key] = value
      }
    }
  }
}

/** Deep clone (everything stored is plain JSON). */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function createStorage(): Storage {
  const defaults = defaultState()
  const state: Record<string, any> = {}

  /**
   * Was the most recent write **ours**?
   *
   * Chrome fires `storage.onChanged` for the extension's own writes too. Permission
   * cleanup happens once inside `set()`; doing it again from `onChanged` would race
   * that `permissions.remove` for the same permission and can report
   * "permission not found" (one superfluous warning).
   */
  let selfWrite = false

  async function set(options: Record<string, any>): Promise<void> {
    selfWrite = true
    await new Promise<void>((resolve, reject) => {
      chromeApi().storage.sync.set(options, () => {
        // Read lastError: a quota error is only visible here.
        const error = chromeApi().runtime.lastError
        if (error) {
          reject(new Error(error.message ?? 'chrome.storage.sync.set failed'))
          return
        }
        resolve()
      })
    })
    Object.assign(state, options)
    // The origins changed → stale host permissions should be cleaned up (§6.8).
    //
    // **Only here.** Chrome fires `storage.onChanged` for our own writes, so doing it
    // there as well would clean twice for one change — the second pass races the
    // first for the same `permissions.remove` and can report "permission not found".
    // The `onChanged` path only handles changes written by **another window** (below).
    if (options.origins) {
      cleanPermissions()
    }
  }

  /**
   * Remove stale host permissions (the mechanism behind upstream #287).
   *
   * The old implementation called it `md.storage.bug()`: after an extension reload,
   * previously granted host permissions stay behind; when the user deletes an origin,
   * its permission should go with it. §6.8 says to **keep** this behaviour and to
   * trigger it **reliably** after `origins` changes.
   *
   * It compares the **origin** of an entry against a **pattern**: `https://example.com/*`
   * minus the trailing `/*` is `https://example.com` — that is what `slice(0, -2)`
   * meant in the old implementation, kept here for parity.
   *
   * Failures are only logged: a failed cleanup must not take the background down (and
   * certainly not `init()`).
   */
  function cleanPermissions(): void {
    // Do not clean before the origin table has been read — that would revoke the
    // permissions the user just granted.
    if (!state.origins || typeof state.origins !== 'object') return

    try {
      chromeApi().permissions.getAll((permissions) => {
        const error = chromeApi().runtime.lastError
        if (error) {
          console.warn(
            '[markdown-viewer] failed to read permissions - ' + (error.message ?? 'unknown reason'),
          )
          return
        }
        const origins = Object.keys(state.origins)
        const stale = (permissions.origins ?? []).filter(
          (origin) => origins.indexOf(origin.slice(0, -2)) === -1,
        )
        if (stale.length === 0) return
        chromeApi().permissions.remove({origins: stale}, (removed) => {
          const removeError = chromeApi().runtime.lastError
          if (removeError) {
            console.warn(
              '[markdown-viewer] failed to clean up stale permissions - ' +
                (removeError.message ?? 'unknown reason'),
            )
            return
          }
          // A `false` return means the permission is still there — do not report
          // success (the class of bug behind upstream #287: treating "not revoked"
          // as "revoked").
          if (removed === false) {
            console.warn(
              '[markdown-viewer] the stale permission could not be revoked - ' + stale.join(', '),
            )
            return
          }
          console.log('[markdown-viewer] removed stale host permissions: ' + stale.join(', '))
        })
      })
    } catch (err) {
      console.warn('[markdown-viewer] failed to clean up stale permissions', err)
    }
  }

  function init(): Promise<void> {
    // Return the Promise **synchronously**: callers must be able to register their
    // listeners first and await it afterwards.
    return new Promise<void>((resolve, reject) => {
      try {
        chromeApi().storage.sync.get(null, (items) => {
          try {
            // Read lastError: Chrome reports a failed read here.
            const error = chromeApi().runtime.lastError
            if (error) {
              console.warn(
                '[markdown-viewer] could not read storage, using the defaults - ' +
                  (error.message ?? 'unknown reason'),
              )
            }
            // Use what is stored, otherwise the defaults. The stored copy has to be
            // cloned — using `defaults` directly would let the migration rewrite the
            // defaults themselves.
            const stored =
              !error && items && Object.keys(items).length ? items : defaults
            Object.assign(state, clone(stored))
            fillCompilerDefaults(state)
            migrate(state)
            // A failed write-back must **not** reject `init()`: `state` is already
            // filled in memory, and a rejected `ready` paralyses the whole background
            // (no more probes, every message answers `{error}`). The old
            // implementation had no such coupling — it fired `set(state)` and moved
            // on.
            //
            // A failed write is logged explicitly (no silent degradation) and then
            // resolves as usual.
            set(state).then(
              () => resolve(),
              (err) => {
                console.error(
                  '[markdown-viewer] could not write back to storage - ' +
                    ((err as Error)?.message ?? err),
                )
                // The write failed but `state` is filled in memory — clean the stale
                // permissions anyway (the success path does it inside `set()`, so
                // this is not a duplicate).
                cleanPermissions()
                resolve()
              },
            )
          } catch (err) {
            reject(err as Error)
          }
        })
      } catch (err) {
        reject(err as Error)
      }
    })
  }

  // Refresh the in-memory state when another window (the options page) changes a
  // setting. The current implementation only updates from `set()`; multi-window is
  // not synchronised otherwise.
  chromeApi().storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return
    // Record whether this change was ours before clearing the flag — Chrome may fire
    // `onChanged` several times for one write (once per key).
    const ours = selfWrite
    selfWrite = false
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) {
        delete state[key]
      } else {
        state[key] = change.newValue
      }
    }
    // Filling defaults and migrating are invariants of `state` — a **partial**
    // configuration written by another window (a compiler block with only a few
    // keys) has to be completed as well.
    fillCompilerDefaults(state)
    migrate(state)
    // The origins changed → clean up stale host permissions.
    //
    // **Only when the change is not ours**: Chrome also fires `onChanged` for our own
    // writes, and those were already handled inside `set()` — doing it again would
    // race that `permissions.remove` and can report "permission not found".
    if (changes.origins && !ours) {
      cleanPermissions()
    }
  })

  return {defaults, state, init, set}
}
