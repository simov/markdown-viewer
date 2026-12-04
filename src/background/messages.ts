/**
 * Message routing: everything the content script, the popup and the options page
 * send lands here.
 *
 * ## The three content-script branches
 *
 * - **`boot`**: the content script asks for the markdown source and the settings on
 *   startup. When the fetch fails it falls back to the page's own text — and
 *   **warns loudly** in the console, never silently.
 * - **`source`**: the autoreload poll asks for the source (a content script cannot
 *   fetch `file://` itself).
 * - **`prism`**: ask the background to inject the syntax files of non-core languages
 *   into the isolated world — see below.
 *
 * ## Why non-core languages have to be injected by the background
 *
 * The content script runs in the **isolated world**. Prism's autoloader loads a
 * language with `document.createElement('script')`, and in Chrome a script element
 * created that way executes in the **page's main world** — it defines
 * `Prism.languages.<lang>` on the page's Prism, while ours lives in the isolated
 * world. **Two different objects**, so the autoloader route is dead here.
 *
 * That is also the real mechanism behind upstream #271: the old code assigned to
 * `Prism.plugins.autoloader.addScript`, an API that **does not exist** (the
 * autoloader only exposes `languages_path` / `use_minified` / `loadLanguages`), so
 * the autoloader did its own thing → the language landed in the main world → the
 * isolated-world Prism waited forever.
 *
 * The only mechanism that works is `chrome.scripting.executeScript({files})`: it
 * targets `ISOLATED` by default, the same world as the content script and our Prism.
 */
import {compilerSpecs} from '../shared/compiler-specs'
import {uiThemeList} from '../shared/theme-specs'
import {fetchSource} from './source'
import type {Storage} from './storage'
import {chromeApi} from '../types/chrome'

export type MessagesOptions = {
  storage: Storage
  /** Sets the toolbar icon. */
  icon: () => void | Promise<void>
  /** Called when a content script boots (its boot message is the "I am up" signal). */
  onBoot?: (tabId: number) => void
}

/** The per-item quota of `chrome.storage.sync` (QUOTA_BYTES_PER_ITEM). */
const QUOTA_BYTES_PER_ITEM = 8192

/** Storage key of the custom theme — the quota counts "key + value". */
const CUSTOM_KEY = 'custom'

/** Number of UTF-8 bytes. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * Cache for `prism-deps.json` — reading it once is enough (it is a static file
 * generated at build time).
 */
let prismDeps: Record<string, string[]> | null = null

/** Clear the cache (used by unit tests). */
export function resetPrismDeps(): void {
  prismDeps = null
}

/**
 * Read the dependency map generated at build time.
 *
 * The shape of `prism-deps.json`:
 *
 * ```json
 * {"core": ["markup", "css", "clike", "javascript"],
 *  "deps": {"cpp": ["c", "cpp"], "python": ["python"]}}
 * ```
 *
 * `deps[lang]` is the injection list **in dependency order** (dependencies first,
 * the language itself last), with the core languages already removed — those ship
 * with `prism.min.js`. The keys are the list of languages Prism actually has: if the
 * user writes `language-foo` and Prism has no `foo`, the key is absent.
 */
export async function loadPrismDeps(): Promise<Record<string, string[]>> {
  if (prismDeps) return prismDeps
  const response = await fetch(chromeApi().runtime.getURL('/vendor/prism-deps.json'))
  if (!response.ok) {
    throw new Error('cannot read prism-deps.json - HTTP ' + response.status)
  }
  const json = (await response.json()) as {deps?: Record<string, string[]>}
  prismDeps = json.deps ?? {}
  return prismDeps
}

/**
 * Inject the languages that are used into the **isolated world**.
 *
 * Ordering: the dependency closure of each language is already sorted (dependencies
 * first); concatenating them in request order and dropping duplicates yields a valid
 * global order — a dependency always precedes whatever depends on it.
 */
export async function injectLanguages(
  tabId: number,
  languages: string[],
): Promise<{ok: boolean, error?: string, skipped?: string[]}> {
  const deps = await loadPrismDeps()
  const skipped: string[] = []
  const files: string[] = []

  for (const language of languages) {
    const list = deps[language]
    if (!list) {
      // The user wrote `language-foo` and Prism has no `foo` — skip it, the whole
      // injection must not fail because of it (the other languages still highlight).
      skipped.push(language)
      continue
    }
    for (const item of list) {
      const file = `/vendor/prism/prism-${item}.min.js`
      if (!files.includes(file)) files.push(file)
    }
  }

  if (files.length > 0) {
    await chromeApi().scripting.executeScript({
      target: {tabId},
      files,
      injectImmediately: true,
    })
  }

  if (skipped.length > 0) {
    console.warn('[markdown-viewer] Prism has no such language, skipped: ' + skipped.join(', '))
    return {ok: true, skipped}
  }
  return {ok: true}
}

/**
 * The settings carried back by the boot message.
 *
 * Only what the content script actually uses — **not** the whole state (things like
 * `origins` have nothing to do with rendering).
 */
export function bootState(state: Record<string, any>): Record<string, any> {
  const compiler = state.compiler
  const result: Record<string, any> = {
    theme: state.theme,
    raw: state.raw,
    themes: state.themes,
    content: state.content,
    compiler,
    custom: state.custom,
    icon: state.settings?.icon ?? 'default',
  }
  const options = state[compiler]
  if (options) {
    result[compiler] = options
  }
  return result
}

/**
 * Revoke the host permission of one origin.
 *
 * Returns true when **that origin no longer has a host permission**.
 *
 * The return value of `permissions.remove` only says "was something actually
 * revoked": it is also false when the permission was never granted — but in that
 * case "no permission" is exactly the result we want. So when it cannot revoke, ask
 * `permissions.getAll` again and answer by **whether the permission is still there**
 * (upstream #287: do not report "not revoked" as success).
 */
async function revokeOriginPermission(origin: string): Promise<boolean> {
  const removed = await removePermission(origin)
  if (removed) return true
  return !(await hasOriginPermission(origin))
}

/** Promise wrapper around `permissions.remove`. Logs and resolves false on failure. */
function removePermission(origin: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chromeApi().permissions.remove({origins: [`${origin}/*`]}, (removed) => {
        // lastError is only set during the callback — reading it also silences
        // Chrome's warning.
        const error = chromeApi().runtime.lastError
        if (error) {
          console.warn(
            '[markdown-viewer] failed to revoke the host permission - ' +
              (error.message ?? 'unknown reason'),
          )
          resolve(false)
          return
        }
        resolve(Boolean(removed))
      })
    } catch (err) {
      console.warn('[markdown-viewer] failed to revoke the host permission', err)
      resolve(false)
    }
  })
}

/** Whether this origin still has a host permission. Unreadable counts as "no". */
function hasOriginPermission(origin: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chromeApi().permissions.getAll((permissions) => {
        const error = chromeApi().runtime.lastError
        if (error) {
          console.warn(
            '[markdown-viewer] failed to read permissions - ' + (error.message ?? 'unknown reason'),
          )
          resolve(false)
          return
        }
        resolve((permissions.origins ?? []).indexOf(`${origin}/*`) !== -1)
      })
    } catch (err) {
      console.warn('[markdown-viewer] failed to read permissions', err)
      resolve(false)
    }
  })
}

export function createMessages(options: MessagesOptions): (
  req: any,
  sender: any,
  sendResponse: (res?: any) => void,
) => boolean {
  const {storage, icon, onBoot} = options

  /** Notify the content script in the active tab (used when the popup changes settings). */
  function notifyContent(request: Record<string, unknown>): void {
    chromeApi().tabs.query({active: true, currentWindow: true}, (tabs) => {
      // Read lastError: Chrome reports a failed query here, and not reading it
      // leaves an "Unchecked runtime.lastError" warning behind.
      const error = chromeApi().runtime.lastError
      if (error) {
        console.warn(
          '[markdown-viewer] failed to query the current tab - ' +
            (error.message ?? 'unknown reason'),
        )
        return
      }
      const tabId = tabs?.[0]?.id
      if (tabId === undefined) return
      chromeApi().tabs.sendMessage(tabId, request, () => {
        // This errors when there is no content script — read lastError so Chrome
        // does not warn.
        void chromeApi().runtime.lastError
      })
    })
  }

  async function handle(req: any, sender: any, sendResponse: (res?: any) => void): Promise<void> {
    const state = storage.state

    switch (req?.message) {
      // ---- content script --------------------------------------------
      case 'boot': {
        const tabId = sender?.tab?.id
        const url = sender?.tab?.url ?? sender?.url
        // The content script booted — report liveness **first**, then fetch the
        // source. The fetch may take hundreds of milliseconds (network), and this
        // signal is what the background's liveness probe waits for.
        onBoot?.(tabId)
        const result = await fetchSource(url)
        let markdown = ''
        if (result.ok) {
          markdown = result.markdown
        } else {
          // Do **not** read the page text here with `executeScript`: that needs the
          // host permission too, and the case it covers is precisely "the background
          // cannot fetch the source at all" (`file://` fetch rejected with a security
          // error) — both paths would fail together, leaving an empty markdown and a
          // blank page. The content script is already in that document; reading
          // `<pre>` needs no permission at all.
          console.warn(
            '[markdown-viewer] could not fetch the source (' + result.error +
              ') - the content script will read the text from the page instead'
          )
        }
        sendResponse({markdown, state: bootState(state)})
        return
      }

      case 'source': {
        const url = sender?.tab?.url ?? sender?.url
        const result = await fetchSource(url)
        if (result.ok) {
          sendResponse({ok: true, markdown: result.markdown})
        } else {
          sendResponse({ok: false, error: result.error})
        }
        return
      }

      case 'prism': {
        const tabId = sender?.tab?.id
        const languages: string[] = Array.isArray(req.languages)
          ? req.languages.filter((language: unknown): language is string => typeof language === 'string')
          : []
        if (tabId === undefined) {
          sendResponse({ok: false, error: 'no tab to inject into'})
          return
        }
        try {
          sendResponse(await injectLanguages(tabId, languages))
        } catch (err) {
          // A failed injection must still answer — the content script is waiting for
          // this reply before it highlights anything.
          sendResponse({ok: false, error: errorMessage(err)})
        }
        return
      }

      // ---- popup ----------------------------------------------------
      case 'popup': {
        const compiler = state.compiler
        sendResponse({
          ...state,
          options: state[compiler],
          description: compilerSpecs[compiler]?.description ?? {},
          compilers: Object.keys(compilerSpecs),
          // The theme list also comes from the single source of truth
          // (`themeSpecs`) — the popup and the options page no longer keep their own
          // hand-copied array (that copy was missing five new themes).
          themeList: [...uiThemeList],
          themes: state.themes,
          settings: {theme: state.settings?.theme},
        })
        return
      }

      case 'popup.theme': {
        await storage.set({theme: req.theme})
        notifyContent({message: 'theme', theme: req.theme})
        sendResponse()
        return
      }

      case 'popup.raw': {
        await storage.set({raw: req.raw})
        notifyContent({message: 'raw', raw: req.raw})
        sendResponse()
        return
      }

      case 'popup.themes': {
        await storage.set({themes: req.themes})
        notifyContent({message: 'themes', themes: req.themes})
        sendResponse()
        return
      }

      case 'popup.defaults': {
        // Restore the defaults: keep the user's origins (their permissions were
        // granted separately), reset everything else.
        const restored = {...storage.defaults, origins: state.origins}
        await storage.set(restored)
        notifyContent({message: 'reload'})
        sendResponse()
        return
      }

      case 'popup.compiler.name': {
        await storage.set({compiler: req.compiler})
        notifyContent({message: 'reload'})
        sendResponse()
        return
      }

      case 'popup.compiler.options': {
        await storage.set({[req.compiler]: req.options})
        notifyContent({message: 'reload'})
        sendResponse()
        return
      }

      case 'popup.content': {
        await storage.set({content: req.content})
        notifyContent({message: 'reload'})
        sendResponse()
        return
      }

      case 'popup.advanced': {
        // The old implementation used `chrome.management.getSelf` on Firefox — but
        // the manifest never requested the management permission, so that branch
        // threw immediately. `runtime.openOptionsPage` is supported by both
        // (Firefox 55+) and behaves the same.
        chromeApi().runtime.openOptionsPage?.()
        sendResponse()
        return
      }

      // ---- mathjax ---------------------------------------------------
      case 'mathjax.inject': {
        // The content script asks the background to inject one MathJax file into the
        // **isolated world**.
        //
        // MathJax's loader loads files on demand (character data for font variants,
        // TeX extensions) with `document.createElement('script')` — and in Chrome a
        // script element created that way executes in the **page's main world**,
        // registering its result on the page's MathJax while ours lives in the
        // isolated world (the same trap as Prism's autoloader).
        // `executeScript({files})` targets ISOLATED by default, the same world as the
        // content script — the only route that works.
        const tabId = sender?.tab?.id
        const file = req.file
        if (tabId === undefined) {
          sendResponse({ok: false, error: 'no tab to inject into'})
          return
        }
        // Only MathJax's own directory: this message could otherwise push any file of
        // the extension into a page.
        if (typeof file !== 'string' || !file.startsWith('/vendor/mathjax/')) {
          sendResponse({ok: false, error: 'only MathJax files may be injected: ' + String(file)})
          return
        }
        try {
          await chromeApi().scripting.executeScript({
            target: {tabId},
            files: [file],
            injectImmediately: true,
          })
          sendResponse({ok: true})
        } catch (err) {
          sendResponse({ok: false, error: errorMessage(err)})
        }
        return
      }

      // ---- origins ---------------------------------------------------
      case 'options.origins': {
        sendResponse({origins: state.origins, match: state.match})
        return
      }

      case 'origin.add': {
        const origins = {...state.origins}
        origins[req.origin] = {
          header: true,
          path: true,
          // The template is the **top level** `state.match` — the same value the
          // options page puts into the new row and shows in the "Path Matching
          // RegExp" field (options/origins.js).
          //
          // The stored value has to **match what is displayed**: when the user
          // changed the top-level match to their own regexp, the UI shows it while
          // the stored value used to be the built-in default — the two only agreed
          // again after the user edited that field by hand.
          //
          // Only when the top-level match is missing/empty (a very old
          // configuration) does it fall back to the built-in default.
          match:
            typeof state.match === 'string' && state.match !== ''
              ? state.match
              : storage.defaults.match,
        }
        await storage.set({origins})
        sendResponse()
        return
      }

      case 'origin.remove': {
        const origin = req.origin
        const origins = {...state.origins}
        delete origins[origin]
        // **Update storage first, then revoke the permission** (upstream #287).
        // The other way round leaves the permission behind while storage no longer
        // has the origin: the extension can still reach that site while the user
        // believes it is gone.
        await storage.set({origins})
        // A failed revoke is **not** a success — tell the caller, it has to show this
        // to the user.
        const revoked = await revokeOriginPermission(origin)
        if (revoked) {
          sendResponse({ok: true})
        } else {
          sendResponse({
            ok: false,
            error:
              'Failed to revoke the host permission for ' + origin +
              ' — it may still be granted',
          })
        }
        return
      }

      case 'origin.update': {
        const origins = {...state.origins}
        origins[req.origin] = req.options
        await storage.set({origins})
        sendResponse()
        return
      }

      // ---- settings --------------------------------------------------
      case 'options.settings': {
        sendResponse(state.settings)
        return
      }

      case 'options.icon': {
        await storage.set({settings: req.settings})
        await icon()
        sendResponse()
        return
      }

      case 'options.theme': {
        await storage.set({settings: req.settings})
        sendResponse()
        return
      }

      // ---- custom theme ----------------------------------------------
      case 'custom.get': {
        sendResponse(state.custom)
        return
      }

      case 'custom.set': {
        // **Check the size before writing** (§7 / upstream #300):
        // `chrome.storage.sync` allows 8 KB per item (QUOTA_BYTES_PER_ITEM). Answer
        // with an explicit error instead of triggering the browser's quota exception
        // and passing its raw wording on to the user.
        const size = byteLength(JSON.stringify(req.custom ?? {})) + CUSTOM_KEY.length
        if (size > QUOTA_BYTES_PER_ITEM) {
          sendResponse({
            error:
              'the custom theme is larger than ' + QUOTA_BYTES_PER_ITEM +
              ' bytes (currently ' + size + '); please shorten it',
          })
          return
        }
        try {
          await storage.set({custom: req.custom})
          sendResponse()
        } catch (err) {
          // **Every** error path must answer: the old implementation only replied
          // when the quota message **matched** a hard-coded pattern, and Firefox's
          // wording did not — so `sendResponse` never came, the port closed and
          // nothing happened (upstream #300). The error message no longer depends on
          // a hard-coded regexp either.
          sendResponse({error: 'Failed to save the custom theme: ' + errorMessage(err)})
        }
        return
      }

      default:
        // Unknown message: ignore it quietly, but tell the caller (it would otherwise
        // wait for a reply forever).
        sendResponse({error: 'unknown message: ' + String(req?.message)})
    }
  }

  return (req: any, sender: any, sendResponse: (res?: any) => void): boolean => {
    // Answer even when the background itself throws — the caller is waiting.
    handle(req, sender, sendResponse).catch((err) => {
      console.error('[markdown-viewer] message handling failed', err)
      try {
        sendResponse({error: errorMessage(err)})
      } catch {
        // The channel is already closed — nothing left to do.
      }
    })
    // Return true: keep the channel open for the async reply.
    return true
  }
}

/** Error message: prefer `error.message`. */
function errorMessage(err: unknown): string {
  const message = (err as {message?: unknown})?.message
  return typeof message === 'string' && message ? message : String(err)
}
