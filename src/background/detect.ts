/**
 * Detection: should this page be rendered as Markdown?
 *
 * ## Flow
 *
 * 1. `info.status` is neither `loading` nor `complete` → ignore;
 * 2. no URL → ignore;
 * 3. `matchOrigin` finds the matching origin — **path matching (`origin.match`)
 *    happens inside**, and a user-written regexp gets no `i` flag (only the
 *    migrated default carries its own `(?i)`);
 * 4. `origin.header` is set → probe `document.contentType`, ignore on mismatch;
 * 5. inject.
 *
 * ## What was removed
 *
 * The old `background/detect.js` had two traps:
 *
 * - a probe block `executeScript({func: () => JSON.stringify({url, header, loaded})})`
 *   that went together with `document.querySelector('pre').style.visibility = 'hidden'`
 *   in the injection block — both crashed on a page without a `<pre>`
 *   (upstream #209 / #267 / #247). Now only `document.contentType` is probed (a
 *   property of the document, not its structure) and it is **wrapped in try/catch**:
 *   missing permission, a restricted page, a tab that is already gone — none of
 *   these may take the chain down.
 * - the one-shot wakeup reload (`onwakeup` + `chrome.webRequest`), which worked
 *   around the storage race. Once the race was fixed it was unnecessary and actively
 *   harmful (one extra page reload). Replaced by: inject once on `loading`, confirm
 *   with a ping on `complete`, inject once more if nothing answered.
 */
import {matchOrigin, matchesContentType} from '../shared/origin-match'
import {chromeApi} from '../types/chrome'

export type DetectOptions = {
  /** Current state. The object identity is stable, so reads are always current. */
  state: Record<string, any>
  /** Injection. */
  inject: (tabId: number) => Promise<void>
  /** Liveness probe: is the content script up? */
  probe: (tabId: number) => Promise<boolean>
}

/** URLs that look like Markdown — used to explain "not picked up" instead of silence. */
const MD_URL = /.(?:markdown|mdown|mkdn|md|mkd|mdwn|mdtxt|mdtext)(?:[?#].*)?$/i

export function createDetect({state, inject, probe}: DetectOptions): {
  tab(id: number, info: {status?: string}, tab: {url?: string}): Promise<void>
} {
  return {
    tab: async (id: number, info: {status?: string}, tab: {url?: string}): Promise<void> => {
      const status = info.status
      if (status !== 'loading' && status !== 'complete') return
      /** One navigation emits two events (loading / complete); diagnose on the first. */
      const first = status === 'loading'

      const url = tab.url
      if (!url) return

      let origin
      try {
        origin = matchOrigin(state.origins ?? {}, url)
      } catch (err) {
        // The URL does not parse — do not treat it as a match.
        console.warn('[markdown-viewer] failed to parse the page URL: ' + url, err)
        return
      }

      // ---- local file diagnostics -----------------------------------------
      //
      // `file://` has two independent traps, and both only look like "the extension
      // does nothing":
      //
      // 1. **Permission**: since Firefox 153, `file://` access is a **separate,
      //    default-off** permission (the "Access local files on your computer"
      //    switch on the about:addons permissions page). Without it the extension
      //    cannot even touch a local file and the content script is never injected.
      //    Chrome has the same trap: "Allow access to file URLs" on the details page
      //    of chrome://extensions.
      // 2. **The match regexp**: the origin's `match` does not match this file name
      //    (the default only accepts `.md` / `.markdown` and friends, and it is
      //    case sensitive unless it is the migrated one with `(?i)`).
      //
      // Both used to be **completely silent**: with a missing permission the
      // "content-type probe failed" line took the blame, and a non-matching `match`
      // logged nothing at all. Say it out loud here.
      if (url.startsWith('file:')) {
        const allowed = await fileSchemeAccess()
        if (allowed === false) {
          if (first) {
            console.warn(
              '[markdown-viewer] no local file access permission - ' +
                'since Firefox 153 (Chrome works the same way) file:// access is a ' +
                'permission that is off by default. Open about:addons -> Markdown Viewer -> ' +
                'Permissions -> "Access local files on your computer" ' +
                '(Chrome: chrome://extensions -> Details -> "Allow access to file URLs"). ' +
                'URL not handled: ' + url
            )
          }
          return
        }
        if (!origin) {
          if (first) {
            console.log(
              '[markdown-viewer] the local file did not match any origin - ' +
                'check whether the match regexp under "Settings -> Origins" matches ' +
                'this file name (the default only accepts .md/.markdown and friends). ' +
                'URL not handled: ' + url
            )
          }
          return
        }
        if (first) console.log('[markdown-viewer] local file matched, injecting: ' + url)
      }

      if (!origin) {
        // "Looks like markdown but was not picked up" — the most common source of
        // confusion, and previously **completely silent**. Remote sites especially:
        // the default origin table only contains `file://`, so the user has to add an
        // entry under "Settings -> Origins" and otherwise only sees "it does nothing".
        if (first && MD_URL.test(url)) {
          console.log(
            '[markdown-viewer] this URL looks like Markdown but was not picked up - ' +
              'no origin matches it. ' +
              'For a remote site, add an origin under "Settings -> Origins" ' +
              '(that also requests the host permission for it); ' +
              'for a local file, check the match regexp and the local file permission. ' +
              'URL not handled: ' + url
          )
        }
        return
      }

      if (origin.header) {
        const contentType = await probeContentType(id)
        // No content-type, no rendering: the user asked for content-type detection,
        // and "cannot tell" counts as "does not match".
        if (contentType === null) return
        if (!matchesContentType(origin, contentType)) return
      }

      // ---- injection ------------------------------------------------------
      //
      // **Both timings matter.** The report was "the log says injected but the page
      // is still plain text", and this is where it came from:
      //
      // - `loading`: the page just started loading. Chrome's `injectImmediately` has
      //   document_start semantics, so the scripts land on the **new** document —
      //   Chrome's main path;
      // - `complete`: the **fallback**. Firefox has no `injectImmediately`, and at
      //   `loading` the new document is usually not committed yet, so the scripts
      //   land on the **previous** document and are dropped with the navigation —
      //   while `executeScript` still **resolves**. Hence "injected" in the log and
      //   nothing on the page.
      //
      // So: one injection at `loading` is enough (a failure is **not** retried here,
      // that would only repeat the same failure), and the `complete` pass confirms
      // with a ping and injects once more if needed.
      //
      // **Ask first whether this document already has a content script** (ping only,
      // no boot wait). Why at both timings: `tabs.onUpdated` emits several events for
      // **one** navigation (Firefox especially). Without asking, the second `loading`
      // arrives after the first round finished and its dedup entry is gone → the
      // whole list is injected a **second time**, which resets Prism (wiping the
      // languages injected on demand) and re-runs `content/mathjax.js`.
      if (await ping(id)) return

      if (status === 'complete') {
        await inject(id)
        if (await probe(id)) return
        console.warn(
          '[markdown-viewer] the page has finished loading and the content script ' +
            'still does not answer: ' + url +
            ' - if the page console shows "[markdown-viewer] boot failed", it threw'
        )
        return
      }

      await inject(id)

      if (await probe(id)) return
      // Do **not** re-inject here: at this moment Firefox would not land on the new
      // document anyway, so it only repeats the same failure and makes it look like
      // "it was retried and still did not work".
      console.log(
        '[markdown-viewer] content script has not answered yet; ' +
          'retrying once the page has loaded: ' + url
      )
    },
  }
}

/**
 * Does this extension have local file access?
 *
 * - `true` / `false`: the browser answered (Firefox 153+ has this API);
 * - `null`: **this browser has no such concept** (Chrome only has the switch on
 *   chrome://extensions, with no API to ask), or asking failed — that is **not**
 *   "no permission".
 *
 * So callers treat only `false` as "missing permission" and let `null` through:
 * "cannot tell" must not stop rendering.
 */
export async function fileSchemeAccess(): Promise<boolean | null> {
  const api = chromeApi() as unknown as {
    extension?: {isAllowedFileSchemeAccess?: () => Promise<boolean>}
  }
  const ask = api.extension?.isAllowedFileSchemeAccess
  if (typeof ask !== 'function') return null
  try {
    return await ask.call(api.extension)
  } catch {
    return null
  }
}

/**
 * Probe the page's content-type once.
 *
 * **Must be wrapped in try/catch**: missing permission, cross-origin restrictions, a
 * tab that has been closed — none of these may take the detection chain down (the
 * old implementation crashed right here).
 *
 * Returns null when the probe fails; the caller then gives up on rendering.
 */
export async function probeContentType(tabId: number): Promise<string | null> {
  try {
    const results = await chromeApi().scripting.executeScript({
      target: {tabId},
      func: () => document.contentType,
    })
    const value = results?.[0]?.result
    return typeof value === 'string' ? value : null
  } catch (err) {
    console.warn('[markdown-viewer] content-type probe failed', err)
    return null
  }
}

/**
 * Send `{message: 'ping'}` to a tab and see whether the content script is there.
 *
 * `true` means **the content script answered explicitly** (with `{ok: true}`).
 *
 * ## This used to check "is there a lastError" — which was wrong
 *
 * The content script never replied to a ping (it only answered theme / themes / raw
 * / reload, and those did not reply either), so Chrome always reported
 * "The message port closed before a response was received" — **ping always returned
 * false** and could not distinguish "no content script" from "a content script that
 * does not answer".
 *
 * Now the content script **does** answer a ping (see `handleMessage()` in
 * `src/content/main.ts`), so this checks whether that answer arrived.
 */
export function ping(tabId: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      chromeApi().tabs.sendMessage(tabId, {message: 'ping'}, (response: unknown) => {
        // Read lastError: Chrome reports "no receiver" / "port closed" here.
        // Not reading it leaves an "Unchecked runtime.lastError" warning behind.
        const error = chromeApi().runtime.lastError
        if (error) {
          resolve(false)
          return
        }
        resolve((response as {ok?: unknown} | undefined)?.ok === true)
      })
    } catch {
      resolve(false)
    }
  })
}
