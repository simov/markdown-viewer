/**
 * Prism syntax highlighting.
 *
 * Prism is a global injected as a classic script (`vendor/prism.min.js` → `Prism`),
 * never imported at runtime.
 *
 * ## How non-core languages are loaded (**not through the autoloader**)
 *
 * The content script runs in the **isolated world**. The autoloader loads a language
 * with `document.createElement('script')` + `src` + append — and **a script element
 * created that way executes in the page's main world in Chrome**. It therefore defines
 * `Prism.languages.<lang>` on the **main world's** Prism while ours lives in the
 * **isolated world**: two different objects, so the isolated-world Prism never sees
 * that language.
 *
 * That is also the real mechanism behind upstream issue #271: the old code assigned to
 * `Prism.plugins.autoloader.addScript`, an API that **does not exist** (the autoloader
 * only exposes `languages_path` / `use_minified` / `loadLanguages`), so the autoloader
 * did its own thing → the language went into the main world → the isolated world never
 * got it → non-core languages never highlighted.
 *
 * **The only mechanism that works is injection from the background**:
 * `chrome.scripting.executeScript({files})` targets `ISOLATED` by default, the same
 * world as the content script and our Prism. So this module: scans the document for the
 * languages in use → asks the background to inject them → **waits for that** → then
 * highlights.
 *
 * The autoloader is **no longer bundled**: its route is dead in the isolated world,
 * shipping it was dead weight that made people believe highlighting depends on it (the
 * `languages_path` assignment is gone too — that autoloader never existed, so the
 * assignment had no receiver).
 */
import {registerFeature, resolveColor} from '../namespace'
import type {MdvContext, ResolvedColor} from '../namespace'
import {runtimeUrl, sendMessage, withTimeout} from '../messaging'

/** Prism's global object (only the highlighting part is used here). */
export type PrismApi = {
  highlightAll(): void
}

const scope = globalThis as unknown as {Prism?: PrismApi}

/** Id of the injected `<link>` — used to find it again when removing. */
const PRISM_STYLE_ID = 'mdv-prism-style'

/** How long to wait for the background to inject the language files (ms). */
const INJECT_TIMEOUT = 3000

/**
 * The syntax colour scheme CSS file (inside the extension).
 *
 * `/content/themes.css` is the collection of **markdown themes**, unrelated to Prism's
 * syntax colours. Without this file the extension has no highlighting styles at all —
 * code blocks stay plain text.
 */
export function prismThemeCss(color: ResolvedColor): string {
  return color === 'dark' ? '/vendor/prism-okaidia.min.css' : '/vendor/prism.min.css'
}

/**
 * Scan the document for the languages in use (`language-xxx` class names), deduplicated.
 *
 * Only the `language-` **token** inside a `class` attribute counts (not a substring) —
 * `data-language-xxx` and `my-language-xxx` are not language markers.
 */
export function collectLanguages(html: string): string[] {
  const languages: string[] = []
  const seen = new Set<string>()
  // The attribute name has to be **exactly** `class` — otherwise attribute names that
  // merely end in "class" (`data-class="language-js"`, `ng-class="language-python"`)
  // would be mistaken for it.
  const classAttr = /(?:\s|^)class="([^"]*)"/g
  let match: RegExpExecArray | null
  while ((match = classAttr.exec(html)) !== null) {
    for (const token of match[1].split(/\s+/)) {
      if (!token.startsWith('language-')) continue
      const name = token.slice('language-'.length).toLowerCase()
      if (!name || seen.has(name)) continue
      seen.add(name)
      languages.push(name)
    }
  }
  return languages
}

/**
 * Highlight every code block on the page.
 *
 * **Does not touch the autoloader.** Non-core languages are injected by the
 * **background** (`injectLanguages`) — that has to finish **before** highlighting,
 * otherwise the language does not exist yet.
 *
 * This used to assign `Prism.plugins.autoloader.languages_path`, which was a **no-op**:
 * the autoloader was never injected (`Prism.plugins.autoloader` is undefined) and the
 * assignment had no receiver. Its route is dead in the isolated world anyway (see the
 * file header), so it is **not even bundled** any more — keeping it only made people
 * believe highlighting depended on it.
 */
export function highlightAll(prism: PrismApi): void {
  prism.highlightAll()
}

/**
 * Inject the syntax colour scheme CSS.
 *
 * The previous one is always removed first — two must never stack when the theme
 * changes (okaidia and prism rules override each other, so dark token colours leak into
 * a light theme).
 */
function injectPrismStyle(color: ResolvedColor): void {
  removePrismStyle()
  const link = document.createElement('link')
  link.id = PRISM_STYLE_ID
  link.rel = 'stylesheet'
  link.type = 'text/css'
  link.href = runtimeUrl(prismThemeCss(color))
  document.head.appendChild(link)
}

/** Remove the injected syntax colour scheme CSS. */
function removePrismStyle(): void {
  const existing = document.getElementById(PRISM_STYLE_ID)
  if (existing) existing.remove()
}

/** The reply to the background's `prism` message. */
type InjectResponse = {
  ok?: boolean
  error?: string
}

/**
 * Ask the background to inject the languages in use, and **wait for it**.
 *
 * The background uses `chrome.scripting.executeScript({files})` — that is the isolated
 * world, the same world as our Prism (see the file header).
 *
 * A missing reply must **not block the rest of the flow**: a timeout or an error only
 * logs a line and highlighting continues (languages injected earlier still work). But a
 * timeout is mandatory — without that branch in the background's router, `sendResponse`
 * would never arrive.
 */
async function injectLanguages(languages: string[]): Promise<void> {
  if (languages.length === 0) return
  try {
    const res = await withTimeout<InjectResponse>(
      sendMessage<InjectResponse>({message: 'prism', languages}),
      INJECT_TIMEOUT,
      'Prism language injection'
    )
    if (res?.ok === false) {
      console.error(
        '[markdown-viewer] Prism: the background failed to inject the language - ' +
          (res.error ?? 'unknown reason')
      )
    }
  } catch (err) {
    console.warn(
      '[markdown-viewer] Prism: the language was not injected (' +
        ((err as Error).message ?? 'unknown reason') +
        ') - non-core languages may not be highlighted'
    )
  }
}

export async function init(ctx: MdvContext): Promise<void> {
  const state = ctx.state
  if (!state.content?.syntax) {
    // With highlighting off, an already injected colour scheme **must** go as well —
    // otherwise the page keeps Prism's colours while nothing is highlighted.
    removePrismStyle()
    return
  }

  const prism = scope.Prism
  if (!prism) {
    console.error('[markdown-viewer] Prism is not loaded: vendor/prism.min.js was not injected')
    return
  }

  // The colour scheme follows the resolved mode (`auto` is already expanded from
  // prefers-color-scheme).
  injectPrismStyle(resolveColor(state))

  // Non-core languages are injected by the background (isolated world; the autoloader's
  // own route does not work here). It must finish before highlighting — otherwise the
  // language does not exist yet.
  await injectLanguages(collectLanguages(state.html ?? ''))

  // The old implementation's 20 ms `setTimeout` is **gone**. It existed to "let the DOM
  // settle" — the DOM is now guaranteed current by `redraw.sync()`, so waiting another
  // 20 ms is pure waste (and that delay merely happened to let rAF finish first).
  highlightAll(prism)
}

registerFeature('prism', {init})
