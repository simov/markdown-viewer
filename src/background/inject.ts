/**
 * Injection: feed the content script what it needs, in order.
 *
 * ## Order
 *
 * One `executeScript` call per file, executed **in array order** in the same
 * isolated world (why not a single call with the whole array: see `createInject`).
 * The order is a contract:
 *
 * 1. the compiler (only the selected one);
 * 2. vendor (mithril / prism / mermaid / panzoom);
 * 3. `/content/mathjax.js` (the MathJax configuration) — **before** the MathJax
 *    library: MathJax 4 reads `MathJax.config` once, when the library loads, so a
 *    configuration applied later has no effect;
 * 4. `/content/main.js` — **always last**; by the time it runs everything above is
 *    ready.
 *
 * ## What is deliberately not injected
 *
 * - **`prism-autoloader.min.js`**: the autoloader creates `script` elements with
 *    `document.createElement('script')`, and in Chrome those execute in the
 *    **page's main world** — the language gets defined on the page's Prism, while
 *    ours lives in the isolated world. Two different objects, so the autoloader
 *    route is dead here (non-core languages are injected on demand by the
 *    background, see the `prism` branch in `messages.ts`). Shipping it only makes
 *    people believe highlighting works.
 * - **The `args` global**: the old injection block wrote a global variable into the
 *    page to pass settings, and crashed outright when the page had no `<pre>`
 *    (upstream #209 / #267 / #247). Settings travel through the boot message now.
 */
import {chromeApi} from '../types/chrome'

/** Stylesheets. `themes.css` holds the markdown theme additions, unrelated to Prism. */
export const STYLE_FILES = ['/content/index.css', '/content/themes.css']

/**
 * The files to inject, in order.
 *
 * Extracted so the order can be asserted directly — a wrong order does not throw,
 * it just renders a blank page.
 */
export function injectionFiles(state: Record<string, any>): string[] {
  const content = state.content ?? {}
  return [
    state.compiler === 'markdown-it' && '/vendor/compiler-markdown-it.js',
    state.compiler === 'marked' && '/vendor/compiler-marked.js',
    state.compiler === 'remark' && '/vendor/compiler-remark.js',
    '/vendor/mithril.min.js',
    content.syntax && '/vendor/prism.min.js',
    content.mermaid && '/vendor/mermaid.min.js',
    content.mermaid && '/vendor/panzoom.min.js',
    content.mathjax && '/content/mathjax.js',
    content.mathjax && '/vendor/mathjax/tex-mml-chtml.js',
    '/content/main.js',
  ].filter((file): file is string => Boolean(file))
}

/**
 * Inject **one file per `executeScript` call**.
 *
 * ## Why the whole array cannot go into a single `executeScript({files})`
 *
 * Firefox drops **every remaining file in the array** when one of them throws, and
 * the call still **resolves** (the error only reaches the browser console). So:
 *
 * - `/content/main.js` is last ⇒ it never runs ⇒ the page stays plain text;
 * - the background logs "injected", `executeScript` reports nothing, and the page
 *   console says **nothing at all**.
 *
 * That is the "enabling mathjax turns the page back into plain text" report:
 * `tex-mml-chtml.js` throws `MathJax.loader.checkVersion is not a function` inside a
 * Firefox content script and takes `main.js` down with it.
 *
 * Injecting one by one means a broken file only disables its own feature —
 * `main.js` still runs, the page still renders — and the **background names the
 * file that failed**.
 *
 * ## Order is still a contract
 *
 * `for` + `await` guarantees it (compiler → vendor → mathjax config → main). A
 * single failure does **not** stop the following files, it is only recorded.
 *
 * ## One injection per document (**serial dedup**)
 *
 * Splitting the call made the chain longer (one round-trip per step). The
 * background injects on `loading` plus once more on `complete` as a fallback — and
 * during that `complete` probe `main.js` may **still be queued**, so the whole list
 * gets injected a **second time**. The second `/vendor/prism.min.js` resets Prism to
 * the core build and **wipes the languages injected on demand** (python highlighting
 * disappears); the second `/content/mathjax.js` hits "MathJax is already loaded, so
 * this configuration has no effect".
 *
 * So: **one injection round per tab at a time**, later callers reuse the in-flight
 * promise. `reset()` clears it when a new navigation starts — that is **another
 * document** and must be injected again.
 */
export type Injector = {
  (tabId: number): Promise<void>
  /** A new navigation started: the previous document's injection is irrelevant. */
  reset(tabId: number): void
}

export function createInject(getState: () => Record<string, any>): Injector {
  /** The injection currently running per tab. */
  const running = new Map<number, Promise<void>>()

  async function run(tabId: number): Promise<void> {
    const state = getState()
    const files = injectionFiles(state)
    const api = chromeApi()

    // Styles first: the content script renders asynchronously, so getting the
    // styles down first avoids a flash of unstyled page.
    // A style failure must **not** block the scripts — a page without styles is
    // still readable, a page without scripts is empty.
    try {
      await api.scripting.insertCSS({target: {tabId}, files: STYLE_FILES})
    } catch (err) {
      console.warn('[markdown-viewer] failed to inject styles', err)
    }

    const failed: string[] = []
    for (const file of files) {
      try {
        // ⚠️ **No `injectImmediately`**: Chrome documents that it does not preserve
        // injection order, and with one call per file the order can only come from
        // `await`. The few milliseconds it saves are not worth the contract.
        await api.scripting.executeScript({
          target: {tabId},
          files: [file],
        })
      } catch (err) {
        failed.push(file)
        console.error(
          '[markdown-viewer] injecting ' + file + ' failed (the other files continue)',
          err
        )
      }
    }

    // **The success log has to be honest**: with a per-file try/catch `inject()`
    // never rejects, so "injected" used to be printed **unconditionally** — even
    // when not a single file made it. Half of the "it says injected but the page is
    // plain text" reports were this line lying.
    if (failed.length === 0) {
      console.log('[markdown-viewer] injected ' + files.length + ' files (tab ' + tabId + ')')
    } else if (failed.length === files.length) {
      // **All of them failing** is the **normal** outcome at `loading`: at that
      // moment Firefox has not committed the new document yet and reports
      // "Missing host permission for the tab". The real injection is the `complete`
      // pass. Use info, not warn, or every page load prints a red warning.
      console.info(
        '[markdown-viewer] this injection round had no effect (' + files.length +
          ' files all failed) - if the page just started loading, it is retried once ' +
          'the page has finished loading'
      )
    } else {
      console.warn(
        '[markdown-viewer] only ' + (files.length - failed.length) + '/' + files.length +
          ' files, failed: ' + failed.join(', ')
      )
    }
  }

  const inject = (async (tabId: number): Promise<void> => {
    const current = running.get(tabId)
    if (current) return current
    const task = run(tabId).finally(() => {
      // Only clear our own entry: after a `reset()` this may already be the next round.
      if (running.get(tabId) === task) running.delete(tabId)
    })
    running.set(tabId, task)
    return task
  }) as Injector

  inject.reset = (tabId: number): void => {
    running.delete(tabId)
  }

  return inject
}
