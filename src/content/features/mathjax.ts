/**
 * The MathJax 4 renderer.
 *
 * MathJax is injected as a classic script (`vendor/mathjax/tex-mml-chtml.js`) and
 * exposes the global `MathJax`. MathJax 4 reads `MathJax.config` **once, when the
 * script is evaluated**; changing the global afterwards has no effect. So the
 * configuration has to be on `globalThis.MathJax` **before** the script loads.
 *
 * This module is a separate bundle entry (producing `content/mathjax.js`, see Task 7 /
 * Task 8): it attaches the configuration **at module top level** — "the module was
 * loaded" is the only guarantee, it does not depend on a caller remembering to do it at
 * the right moment. (With a configuration applied after the library loaded, MathJax
 * falls back to `chtml.fontURL = '@mathjax/mathjax-newcm-font/chtml/woff2'` — a bare
 * package specifier the browser cannot resolve, so the fonts 404 under the extension
 * CSP.)
 *
 * Escaping formulas (a literal dollar as `\$`) is left to MathJax's own
 * `processEscapes` — this module does **not** tokenise / restore placeholders before
 * compiling: that approach has been replaced by MathJax's own escape handling, and
 * keeping it would process a formula in two places.
 */
import {registerFeature} from '../namespace'
import type {MdvContext} from '../namespace'
import {runtimeUrl, sendMessage, withTimeout} from '../messaging'

/** The MathJax global (only the typesetting part is used here). */
type MathJaxGlobal = {
  /**
   * A load-time marker: the vendor script sets it synchronously when evaluated
   * (`MathJax.version || (MathJax = {version, …})`). Our pre-set configuration object
   * has **no** `version` — which cleanly separates "the library is loaded" from "the
   * configuration has not been applied yet".
   */
  version?: string
  typesetPromise?: () => Promise<void>
} & Record<string, unknown>

const scope = globalThis as unknown as {MathJax?: MathJaxGlobal}

/**
 * The MathJax font directory: the self-hosted one (`vendor/mathjax/fonts`).
 *
 * Never a CDN — the extension CSP forbids remote scripts, and the extension has to work
 * offline.
 *
 * This is the **single source** of the font URL: the top-level configuration uses it and
 * the renderer no longer computes its own.
 */
export function mathJaxFontUrl(): string {
  return runtimeUrl('/vendor/mathjax/fonts')
}

/**
 * The MathJax TeX extension directory: the self-hosted one
 * (`vendor/mathjax/extensions`).
 *
 * When MathJax 4's loader resolves `[tex]/xxx` it looks up `loader.paths.tex`
 * (**the key is `tex`, without brackets** — the loader's path filter captures "tex" with
 * `/^\[([^\]]*)\]/` and then looks it up in `paths`). The default value is
 * `[mathjax]/input/tex/extensions`, i.e. the library's own directory, which does not
 * exist in the extension — dynamic loading would 404. Pointing it inside the extension
 * is the only way it resolves.
 */
export function mathJaxExtensionsUrl(): string {
  return runtimeUrl('/vendor/mathjax/extensions')
}

/**
 * Turn an extension-internal URL back into an extension-relative path.
 *
 * `chrome-extension://<id>/vendor/…` → `/vendor/…` — which is what
 * `chrome.scripting.executeScript({files})` expects.
 *
 * Anything that is not the extension's own URL is rejected (null): that would mean a
 * remote address in the configuration, and the extension pages' CSP forbids remote
 * scripts — **fail loudly** instead of degrading silently.
 */
export function extensionPathOf(url: string): string | null {
  const base = runtimeUrl('/')
  if (!base) return null
  let target: URL
  let origin: URL
  try {
    target = new URL(url)
    origin = new URL(base)
  } catch {
    return null
  }
  if (target.protocol !== origin.protocol || target.host !== origin.host) return null
  return target.pathname
}

/**
 * How the scripts MathJax loads **on demand** (character data for font variants, TeX
 * extensions) get in.
 *
 * MathJax's loader loads them with `document.createElement('script')` by default — and
 * the content script runs in the **isolated world**: a script element created that way
 * executes in the **page's main world** in Chrome, registering its result on the main
 * world's MathJax while ours lives in the isolated world. **Two different objects**, so
 * this route is dead here (the same trap as Prism's autoloader).
 *
 * `loader.require` is the hook MathJax 4's loader offers for "load it yourself": with it
 * set, the loader no longer injects a `<script>` but asks this function for the module.
 * We have the **background** inject the file into the isolated world with
 * `chrome.scripting.executeScript({files})` — the same route as Prism's non-core
 * languages (ISOLATED by default, the same world as the content script).
 */
export function injectMathJaxFile(url: string): Promise<Record<string, unknown>> {
  const path = extensionPathOf(url)
  if (!path) {
    return Promise.reject(
      new Error('mathjax: unknown load path (only files inside the extension are allowed): ' + url),
    )
  }
  return sendMessage<{error?: string}>({message: 'mathjax.inject', file: path}).then((res) => {
    if (res?.error) throw new Error(res.error)
    return {}
  })
}

/**
 * Build the MathJax configuration.
 *
 * Mirrors the old `content/mathjax.js`: delimiters, escapes, ignored classes and
 * "do not typeset on startup" are all kept. The v3-only `loader.pathFilters` is gone
 * (v4 has no such option); `loader.require` on the other hand is **used** — not as a v3
 * idiom, v4's loader has this hook too: with it set the loader asks us for a module
 * instead of injecting a `<script>` into the page (that route is dead in the isolated
 * world, see `injectMathJaxFile`).
 */
export function buildMathJaxConfig(fontUrl: string, extensionsUrl: string): Record<string, unknown> {
  return {
    tex: {
      inlineMath: [
        ['$', '$'],
        ['\\(', '\\)'],
      ],
      displayMath: [
        ['$$', '$$'],
        ['\\[', '\\]'],
      ],
      processEscapes: true,
    },
    // The following are v3 idioms that no longer have an option in v4 (the v4 menu
    // switch became `enableMenu`, and there is no processing-message overlay).
    // Harmless to keep: v4 ignores unknown configuration keys without warning.
    // They do matter in the v3 fallback build (menu suppression, processing-message
    // suppression, no hash jump) — kept for that.
    showMathMenu: false,
    showProcessingMessages: false,
    messageStyle: 'none',
    skipStartupTypeset: true,
    positionToHash: false,
    options: {
      ignoreHtmlClass: 'tex2jax-ignore',
      // **Turn the accessibility features off** (speech / braille / enrichment):
      // MathJax 4 enables them by default, and they are implemented with SRE's Web
      // Worker — `URL.createObjectURL(new Blob(...))` creates the worker, which then
      // runs `importScripts('moz-extension://…/fonts/…')`.
      //
      // The content script's sandbox origin is **null**, so the worker URL is
      // `blob:null/…`: a cross-origin `importScripts` of an extension script from a null
      // origin, which Firefox rejects outright (`NetworkError: A network error
      // occurred.`) — and this happens on **every page** (v4 defaults
      // `enableEnrichment` to true). Worse, it stalls `typesetPromise` → the render
      // chain stops here → the `scroll` feature that follows never runs → `#_html`
      // stays hidden → **white screen**.
      //
      // With them off, MathJax takes the plain DOM typesetting path and formulas render
      // as usual; the cost is no screen-reader enhancements inside a content script
      // (that route does not work here anyway).
      // ⚠️ Do **not** write `enableAssistiveMml` here: MathJax 4 does not know that
      // option name and logs `Invalid option "enableAssistiveMml"`. The real switch is
      // `menuOptions.settings.assistiveMml` below.
      enableEnrichment: false,
      enableSpeech: false,
      enableBraille: false,
      // Turning off the three above is **not enough**: MathJax still loads SRE (the
      // accessibility speech engine), which looks for its worker under
      // `loader.paths.sre` — we never configured that path, so it is resolved as a fake
      // URL **with `sre` as the host name**: `http://sre//speech-worker.js`, which
      // always fails. The failure is silent (it never reaches the page console) and
      // `typesetPromise` then **never settles** — that is what caused the white screen
      // and the stalled render chain. The real switch is right below.
      // ⚠️ **This group is what actually works.** After building the menu, MathJax 4
      // overwrites the switches above with the **menu defaults**:
      //   `r = options.enableEnrichment = menu.settings.enrich`
      // so writing false on `options` alone does nothing — the menu defaults are all
      // true.
      menuOptions: {
        settings: {
          enrich: false,
          speech: false,
          braille: false,
          assistiveMml: false,
          collapsible: false,
        },
      },
    },
    chtml: {
      fontURL: fontUrl,
      // Turn off adaptive CSS: with it on, MathJax fetches `chtml/dynamic/*.js`
      // (40 files, 5.1 MB) for the characters actually used, and those paths are bare
      // package specifiers (`@mathjax/mathjax-newcm-font/chtml/dynamic`) the browser
      // cannot resolve. With it off, `allStyles` is used: the font CSS is inlined and no
      // dynamic file is fetched at all.
      adaptiveCSS: false,
    },
    loader: {
      // TeX extensions (the ones beyond ams, e.g. physics / mathtools) load from inside
      // the extension.
      paths: {
        tex: extensionsUrl,
        // The character data for font variants (`\mathbb` → the double-struck files,
        // 40 of them) lives here too. MathJax fetches it from jsDelivr by default (the
        // default `paths.fonts` is `https://cdn.jsdelivr.net/npm/@mathjax`) — the
        // extension pages' CSP is `script-src 'self'`, so every remote script is
        // rejected and the formulas would not typeset.
        fonts: fontUrl,
      },
      // Load it ourselves (see `injectMathJaxFile`): the loader no longer injects a
      // `<script>` into the page, the background injects into the isolated world.
      require: injectMathJaxFile,
    },
    startup: {
      typeset: false,
    },
  }
}

/**
 * Attach the configuration to `globalThis.MathJax`.
 *
 * Merge, do not replace: MathJax's script attaches its own API to this object
 * (`typesetPromise` and friends), and replacing it would lose them.
 *
 * **The guard keys off `MathJax.version`**: the vendor script sets it synchronously when
 * evaluated, and our pre-set configuration object has no `version` — so "the library is
 * loaded" and "the configuration has not been applied" are cleanly separated. Calling
 * this after the library loaded only logs an error and **never touches a live
 * instance**.
 *
 * Keying off `typesetPromise` was wrong: `typesetPromise` is only created once startup
 * finishes, so in the window "library loaded, startup not finished" it is `undefined`,
 * the guard does not trigger, and `Object.assign` replaces the running
 * `MathJax.startup` (with its promise / pagePromise / document / input / output /
 * handler / adaptor / elements / extensions / constructors) wholesale — MathJax's own
 * code reads `MathJax.startup.*` in many places in the bundle, and that replacement
 * breaks the running instance.
 */
export function applyMathJaxConfig(config: Record<string, unknown>): void {
  if (scope.MathJax?.version !== undefined) {
    console.error(
      '[markdown-viewer] MathJax is already loaded, so this configuration has no effect - ' +
        'it must be applied before vendor/mathjax/tex-mml-chtml.js is loaded'
    )
    return
  }
  if (!scope.MathJax) scope.MathJax = {}
  Object.assign(scope.MathJax, config)
}

export type MathJaxRenderer = {
  render(): Promise<void>
}

/**
 * The typesetting bound (ms).
 *
 * **MathJax 4's `typesetPromise` never settles inside an extension content script** —
 * Chrome and Firefox alike (measured: the formulas are already in the DOM and the
 * `mjx-container` count is right, but the promise stays pending). And `scroll` runs
 * after the renderers and is what flips `#_html` from hidden to visible, so **the page
 * stays white until the timeout** (measured on Firefox: +10111 ms, exactly the chain's
 * 10 s bound).
 *
 * So it gets its own bound here: **the DOM being updated is enough**, there is no need
 * to wait for it to balance the books. The bound is short because the wait itself is
 * pure waste — formulas are inserted while they are typeset, waiting does not speed
 * that up.
 */
const TYPESET_TIMEOUT = 2000

/**
 * Create a MathJax renderer.
 *
 * **Side-effect free**: it does not apply the configuration. That is guaranteed at
 * module top level (see the file header) — the renderer may be created after the vendor
 * script has loaded, and applying the configuration then is too late and would only hit
 * `applyMathJaxConfig`'s guard (a loud error, with the configuration still not applied).
 */
export function createMathJaxRenderer(): MathJaxRenderer {
  return {
    render: async () => {
      const mathjax = scope.MathJax
      const typeset = mathjax?.typesetPromise
      if (!typeset) {
        throw new Error('MathJax is not loaded: vendor/mathjax/tex-mml-chtml.js was not injected')
      }
      try {
        await withTimeout(typeset.call(mathjax), TYPESET_TIMEOUT, 'MathJax typesetting')
      } catch (err) {
        // A timeout is **not** a typesetting failure: the formulas are already in the
        // DOM, the promise simply never settles. Report it without throwing — the render
        // chain must not stop here.
        // `info`, not `warn`: this is **known normal behaviour** and should not print a
        // warning on every page that has formulas.
        console.info(
          '[markdown-viewer] mathjax: ' +
            ((err as {message?: string})?.message ?? String(err)) +
            ' - the formulas are already visible, continuing'
        )
      }
    },
  }
}

/**
 * Typeset.
 *
 * **Only responsible for `MathJax.typesetPromise()`** — it no longer calls
 * `applyMathJaxConfig`: the configuration is guaranteed at module top level (when the
 * vendor script had not loaded yet); by the time `init` runs the library is loaded, so
 * applying it again would only hit `applyMathJaxConfig`'s guard and would not take
 * effect anyway.
 */
export async function init(ctx: MdvContext): Promise<void> {
  if (!ctx.state.content?.mathjax) return
  const renderer = createMathJaxRenderer()
  await renderer.render()
}

/**
 * Module top level: attach the configuration to `globalThis.MathJax`.
 *
 * This is the **only** guarantee that the configuration takes effect — loading the
 * module applies it, with no caller involved. This module is built as a separate bundle
 * (`content/mathjax.js`), injected before `vendor/mathjax/tex-mml-chtml.js` (see Task 7
 * / Task 8).
 */
applyMathJaxConfig(buildMathJaxConfig(mathJaxFontUrl(), mathJaxExtensionsUrl()))

/**
 * Register the feature module.
 *
 * This module is **not imported by main.ts** — it is its own bundle entry
 * (`content/mathjax.js`). The injection order is `/content/mathjax.js` →
 * `/vendor/mathjax/tex-mml-chtml.js` → `/content/main.js`: the configuration is attached
 * first, then the library loads, then main.js runs and uses the feature. So
 * `mdv.features.mathjax` is registered by this bundle and main.js just uses it.
 */
registerFeature('mathjax', {init})
