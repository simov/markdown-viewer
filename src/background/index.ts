/**
 * Background entry point.
 *
 * ## Two hard constraints
 *
 * **1. Listeners must be registered synchronously.** An MV3 service worker can be
 * torn down at any time, and the browser only wakes it up for **already registered**
 * listeners. Registering after `await storage.init()` means the listeners are simply
 * absent on a cold start and the page is never detected (that is exactly the
 * "double-clicking a .md only fails after a restart" report in upstream #288).
 *
 * **2. Every handler must wait for storage.** `chrome.storage.sync.get()` is
 * asynchronous, and `state.origins` is `undefined` until it resolves — the detector
 * throws on the first access.
 *
 * Together:
 *
 * ```ts
 * const ready = storage.init()          // start loading synchronously
 * chrome.tabs.onUpdated.addListener((id, info, tab) => {
 *   ready.then(() => detect.tab(id, info, tab))   // listener registered sync, waits when handled
 * })
 * ```
 *
 * ## Liveness probe
 *
 * After injecting, confirm the content script is actually up. Two signals:
 *
 * 1. **A ping reply** — the content script answers `{ok: true}` (see
 *    `handleMessage()` in `src/content/main.ts`). That is direct evidence it is
 *    alive *right now*.
 * 2. **The boot message** — the content script always sends it on startup (see
 *    `boot()` in `src/content/main.ts`). Used as a fallback when nothing answers
 *    the ping: "there is no receiver at all" can only be decided this way.
 *
 * Both have to fail before anything is injected again.
 */
import {createStorage} from './storage'
import {createDetect, ping} from './detect'
import {createInject} from './inject'
import {createMessages} from './messages'
import {createIcon} from './icon'
import {chromeApi} from '../types/chrome'

/** How long to wait for the content script to boot (ms). */
const BOOT_TIMEOUT = 500

const storage = createStorage()
// Kick off the async load — do **not** await: the listeners have to be registered first.
const ready = storage.init()

/** Tabs that have already sent a boot message — the content script is alive there. */
const booted = new Set<number>()

/** Pending waiters per tab. */
const waiters = new Map<number, (() => void)[]>()

/** Called when a content script boots. */
function onBoot(tabId: number): void {
  if (tabId === undefined) return
  booted.add(tabId)
  const list = waiters.get(tabId)
  waiters.delete(tabId)
  list?.forEach((resolve) => resolve())
}

/** Wait for a content script to boot. Resolves to false on timeout. */
function waitBooted(tabId: number, timeout: number): Promise<boolean> {
  if (booted.has(tabId)) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const done = () => {
      clearTimeout(timer)
      resolve(true)
    }
    timer = setTimeout(() => {
      const list = (waiters.get(tabId) ?? []).filter((fn) => fn !== done)
      if (list.length > 0) waiters.set(tabId, list)
      else waiters.delete(tabId)
      resolve(false)
    }, timeout)
    const list = waiters.get(tabId) ?? []
    list.push(done)
    waiters.set(tabId, list)
  })
}

const inject = createInject(() => storage.state)

const icon = createIcon({getState: () => storage.state, ready})

const detect = createDetect({
  state: storage.state,
  inject,
  probe: async (tabId: number) => {
    // The content script answers a ping — a reply means it is alive right now.
    if (await ping(tabId)) return true
    // Nothing answered (no receiver at all, or it does not reply) → fall back to
    // the boot message, which the content script always sends on startup.
    return await waitBooted(tabId, BOOT_TIMEOUT)
  },
})

const messages = createMessages({storage, icon, onBoot})

// ---- listeners: registered synchronously, wait for storage when handled --------

// Startup signal: printed when the background script **loaded successfully**.
// This is the first stop when debugging — if the Browser Console does not show
// this line, the background never ran at all (module failed to load, Firefox
// rejected the background configuration, …) and every "nothing happens" symptom
// downstream is a consequence, not a cause.
console.log('[markdown-viewer] background started')

chromeApi().tabs.onUpdated.addListener((id, info, tab) => {
  // The page is navigating: the previous document's content script is gone.
  //
  // ⚠️ **A `loading` event does not mean "a new document"**: one navigation emits
  // several events (Firefox especially). So the injection dedup marker is only
  // cleared when the **previous document actually booted** — that is a real change
  // of document.
  //
  // Clearing it unconditionally: the `loading` injection round is still in flight
  // (eight files, one round-trip each), a repeated `loading` event clears the
  // marker, the `complete` probe finds nothing (the content script genuinely is not
  // up yet) and the whole list is injected a **second time** — `prism.min.js` resets
  // the dynamically injected languages and `content/mathjax.js` hits "MathJax is
  // already loaded, so this configuration has no effect".
  if (info.status === 'loading') {
    if (booted.delete(id)) inject.reset(id)
  }
  ready
    .then(() => detect.tab(id, info, tab))
    .catch((err) => console.error('[markdown-viewer] detection failed', err))
})

chromeApi().runtime.onMessage.addListener((req, sender, sendResponse) => {
  // Return true to keep the message channel open for an async reply.
  //
  // Do **not** return a Promise: before Chrome 122 a listener returning a Promise
  // was not treated as an async response — the channel closed immediately,
  // `sendResponse` was never called, and the content script's boot message waited
  // forever (blank page).
  ready
    .then(() => messages(req, sender, sendResponse))
    .catch((err) => {
      console.error('[markdown-viewer] message handling failed', err)
      try {
        sendResponse({error: (err as {message?: string})?.message ?? 'unknown error'})
      } catch {
        // The channel is already closed — nothing left to do.
      }
    })
  return true
})

// Toolbar icon: set once storage is ready (the old implementation read
// `state.settings.icon` directly and threw while storage was still empty).
ready
  .then(() => icon())
  .catch((err) => console.warn('[markdown-viewer] failed to set the toolbar icon', err))
