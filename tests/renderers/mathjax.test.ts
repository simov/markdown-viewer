import {expect, test} from 'bun:test'
import {
  applyMathJaxConfig,
  buildMathJaxConfig,
  createMathJaxRenderer,
  extensionPathOf,
  injectMathJaxFile,
  mathJaxExtensionsUrl,
  mathJaxFontUrl,
} from '../../src/content/features/mathjax'

const scope = globalThis as unknown as {MathJax?: Record<string, unknown>}

/**
 * The module applies its configuration at import time (top level) — capture it first.
 * Later cases change globalThis.MathJax, and the assertions need this snapshot.
 */
const appliedAtImport = scope.MathJax

const config = buildMathJaxConfig('/vendor/mathjax/fonts', '/vendor/mathjax/extensions')

test('the font URL points inside the extension', () => {
  expect((config.chtml as {fontURL: string}).fontURL).toBe('/vendor/mathjax/fonts')
})

test('adaptiveCSS is off: the 5.1MB of dynamic fonts never enters the extension', () => {
  // With adaptiveCSS off, MathJax 4's addExtension() returns [] outright and addDynamicFontCss()
  // is never called → not one dynamic/*.js is fetched.
  expect((config.chtml as {adaptiveCSS: boolean}).adaptiveCSS).toBe(false)
})

test('the TeX extension path points inside the extension', () => {
  // MathJax 4's loader resolves `[tex]/xxx` through paths.tex: the key is **tex** (without the
  // brackets) — the loader's path filter takes the "tex" captured by `/^\[([^\]]*)\]/` and then
  // looks up paths["tex"]. Written as "[tex]" nobody reads that key and the path falls back to
  // the default `<mathjax root>/input/tex/extensions/xxx.js` — a directory the extension does
  // not have.
  const loader = config.loader as {paths: {tex: string}}
  expect(loader.paths.tex).toBe('/vendor/mathjax/extensions')
})

test('the configuration has no v3-only loader.pathFilters', () => {
  // loader.pathFilters is MathJax 3 syntax and does not exist in v4.
  const loader = config.loader as Record<string, unknown>
  expect(loader.pathFilters).toBeUndefined()
})

test('loader.require loads the on-demand files itself (script injection is dead in the isolated world)', () => {
  // MathJax's loader loads on-demand files with document.createElement('script') by default —
  // a script element created that way executes in the page's main world, while our MathJax lives
  // in the isolated world. loader.require is the hook MathJax 4 leaves for "load it yourself".
  const loader = config.loader as {require?: unknown}
  expect(typeof loader.require).toBe('function')
})

test('the font path points inside the extension (nothing may come from a CDN)', () => {
  // MathJax fetches the character data for font variants from jsDelivr by default (the default
  // value of paths.fonts) — the extension pages' CSP is script-src 'self', so every remote
  // script is rejected and the formulas do not typeset.
  const loader = config.loader as {paths: {tex: string; fonts: string}}
  expect(loader.paths.fonts).toBe('/vendor/mathjax/fonts')
})

test('it does not typeset on startup', () => {
  expect((config.startup as {typeset: boolean}).typeset).toBe(false)
})

test('containers with the given class are ignored', () => {
  expect((config.options as {ignoreHtmlClass: string}).ignoreHtmlClass).toBe('tex2jax-ignore')
})

test('accessibility is off: it would build a Worker from blob:null in a content script, which Firefox always rejects', () => {
  // MathJax 4 has enrichment on by default, and it uses SRE's Web Worker: a worker built from
  // `URL.createObjectURL(new Blob(...))`, which then does
  // `importScripts('moz-extension://…')`. A content script's origin is null, so the cross-origin
  // load is rejected outright (NetworkError) and it holds up typesetPromise → the render chain
  // stops here → scroll never runs → **a white screen**.
  const options = config.options as Record<string, unknown>
  expect(options.enableEnrichment).toBe(false)
  expect(options.enableSpeech).toBe(false)
  expect(options.enableBraille).toBe(false)
})

test('the inline and display delimiters include the dollar sign', () => {
  const tex = config.tex as {inlineMath: string[][]; displayMath: string[][]}
  expect(tex.inlineMath).toContainEqual(['$', '$'])
  expect(tex.displayMath).toContainEqual(['$$', '$$'])
})

test('the configuration is applied to globalThis.MathJax at module top level (no caller needed)', () => {
  expect(appliedAtImport).toBeDefined()
  expect((appliedAtImport?.chtml as {fontURL: string}).fontURL).toBe(mathJaxFontUrl())
  expect((appliedAtImport?.startup as {typeset: boolean}).typeset).toBe(false)
  expect((appliedAtImport?.tex as {inlineMath: string[][]}).inlineMath).toContainEqual(['$', '$'])
  // The pre-set configuration object has no version — that is exactly what the guard uses to
  // tell "the library has loaded"
  expect(appliedAtImport?.version).toBeUndefined()
})

test('the TeX extension path applied at module top level also points inside the extension', () => {
  const loader = appliedAtImport?.loader as {paths: {tex: string}}
  expect(loader.paths.tex).toBe(mathJaxExtensionsUrl())
})

test('applyMathJaxConfig assigns onto the global without losing existing members', () => {
  const before = scope.MathJax
  scope.MathJax = {existing: 'kept'}
  applyMathJaxConfig({chtml: {fontURL: '/vendor/mathjax/fonts'}})
  expect(scope.MathJax.existing).toBe('kept')
  expect((scope.MathJax.chtml as {fontURL: string}).fontURL).toBe('/vendor/mathjax/fonts')
  scope.MathJax = before
})

test('applyMathJaxConfig errors when MathJax has already loaded, and leaves that object alone', () => {
  // A loaded MathJax: the vendor script sets version synchronously, at which point
  // typesetPromise does not exist yet (startup has not finished).
  const loaded = {
    version: '4.1.3',
    startup: {promise: {}, pagePromise: {}, document: {}, input: {}, output: {}},
  }
  const snapshot = structuredClone(loaded)
  const before = scope.MathJax
  const errors: unknown[][] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args)
  }
  scope.MathJax = loaded
  try {
    applyMathJaxConfig({chtml: {fontURL: '/must-not-be-applied'}})
    // That object must be untouched — Object.assign must not swap out startup
    expect(scope.MathJax).toBe(loaded)
    expect(loaded).toEqual(snapshot)
    // And it has to be reported loudly
    expect(errors.length).toBeGreaterThan(0)
  } finally {
    console.error = originalError
    scope.MathJax = before
  }
})

test('createMathJaxRenderer does not apply the configuration (no side effects)', () => {
  const before = scope.MathJax
  const marker = {marker: 'kept'}
  scope.MathJax = marker
  try {
    createMathJaxRenderer()
    expect(scope.MathJax).toBe(marker)
    expect(marker).toEqual({marker: 'kept'})
  } finally {
    scope.MathJax = before
  }
})

test('render throws when MathJax is not loaded', async () => {
  const before = scope.MathJax
  scope.MathJax = undefined
  try {
    await expect(createMathJaxRenderer().render()).rejects.toThrow(/MathJax is not loaded/)
  } finally {
    scope.MathJax = before
  }
})

/* ------------------------------------------------------------------ *
 * The on-demand loading bridge (isolated world)
 *
 * MathJax's loader injects a `<script>` into the page by default — in Chrome a script element
 * created that way executes in the **page's main world**, while our MathJax lives in the isolated
 * world. `loader.require` is the hook MathJax 4 leaves for "load it yourself": with it set, the
 * loader asks us for the module and we have the background inject it into the isolated world.
 * ------------------------------------------------------------------ */

const chromeScope = globalThis as unknown as {
  chrome?: {
    runtime?: {
      getURL?: (path: string) => string
      sendMessage?: (message: unknown, callback: (response: unknown) => void) => void
      lastError?: {message?: string}
    }
  }
}

/** Install a fake chrome (only runtime.getURL). */
function stubChrome(url = 'chrome-extension://testid'): () => void {
  const previous = chromeScope.chrome
  chromeScope.chrome = {runtime: {getURL: (path: string) => url + path}}
  return () => {
    if (previous === undefined) delete chromeScope.chrome
    else chromeScope.chrome = previous
  }
}

test('extensionPathOf turns an extension URL back into a relative path', () => {
  const restore = stubChrome()
  try {
    expect(
      extensionPathOf('chrome-extension://testid/vendor/mathjax/fonts/x.js')
    ).toBe('/vendor/mathjax/fonts/x.js')
  } finally {
    restore()
  }
})

test('extensionPathOf rejects URLs that are not the extension itself', () => {
  const restore = stubChrome()
  try {
    // Remote addresses are always rejected — the extension pages' CSP forbids remote scripts, so
    // fail loudly instead of degrading silently.
    expect(extensionPathOf('https://cdn.jsdelivr.net/npm/@mathjax/x.js')).toBeNull()
    expect(extensionPathOf('chrome-extension://other/vendor/mathjax/x.js')).toBeNull()
  } finally {
    restore()
  }
})

test('injectMathJaxFile goes through the background, and errors on a bad path', async () => {
  const restore = stubChrome()
  const sent: unknown[] = []
  const previousSend = chromeScope.chrome
  try {
    // Swap in a chrome that keeps score: sendMessage goes through chrome.runtime.sendMessage.
    chromeScope.chrome = {
      runtime: {
        getURL: (path: string) => 'chrome-extension://testid' + path,
        sendMessage: (message: unknown, callback: (response: unknown) => void) => {
          sent.push(message)
          callback({ok: true})
        },
        lastError: undefined,
      },
    }
    await injectMathJaxFile('chrome-extension://testid/vendor/mathjax/fonts/x.js')
    expect(sent).toEqual([{message: 'mathjax.inject', file: '/vendor/mathjax/fonts/x.js'}])
  } finally {
    chromeScope.chrome = previousSend
    restore()
  }
})

test('injectMathJaxFile rejects a remote address outright', async () => {
  const restore = stubChrome()
  try {
    await expect(injectMathJaxFile('https://cdn.jsdelivr.net/x.js')).rejects.toThrow(/unknown load path/)
  } finally {
    restore()
  }
})
