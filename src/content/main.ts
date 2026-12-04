/**
 * Content script entry point.
 *
 * The flow (the order cannot be changed):
 *
 * 1. `ensureNamespace()` returns (creating it if needed) `globalThis.mdv`.
 * 2. `chrome.runtime.sendMessage({message: 'boot'})` asks the background for the
 *    markdown source and the settings. This replaces the old `args` global channel
 *    (§2.4) — that one worked by having the background write a global variable into
 *    the page, and it crashed outright on a page without a `<pre>`.
 * 3. Strip the frontmatter; set `document.title` when it carries one.
 * 4. Pick a compiler; throw and stop if there is none.
 * 5. Compile → post-process (emoji / mermaid classes / ToC / anchors).
 * 6. Mount into `document.body` with mithril.
 * 7. `await` each feature's `init(ctx)` in order.
 *
 * ## Feature initialisation order
 *
 * **Renderers first → scroll position → autoreload**:
 * `prism` → `mermaid` → `mathjax` → `scroll` → `autoreload`.
 *
 * By the time `scroll` runs, rendering is finished, so it does not have to poll for
 * mermaid / mathjax. The old `content/scroll.js` polled `mj.loaded`, a global that
 * the old `content/mathjax.js` defined for itself (`var mj = {loaded: false, …}`) —
 * **there is no `mj` in the new architecture**, so copying that poll would wait
 * forever, and the visibility of `#_html` was set inside that poll's callback: the
 * page would stay **invisible forever**.
 *
 * ## One failing feature must not take the chain down
 *
 * `mermaid.run()` throws on a diagram with a syntax error. The old implementation
 * threw inside a `setTimeout`, which is just an uncaught timer error and leaves the
 * page alone; here it is awaited, so without catching it the initialisation chain
 * stops at mermaid, `scroll` never runs and the page stays invisible. Hence a
 * try/catch per feature: the error reaches the console, the page does not die.
 *
 * ## A redraw must be **synchronous**
 *
 * mithril's `redraw()` is scheduled on rAF and returns `undefined` — you cannot
 * `await` it. The features would work on the **old DOM**, the next frame would
 * replace the contents of `#_html` with the new HTML and the freshly rendered
 * mermaid SVGs / typeset formulas / highlighting would be **wiped out**.
 * So redrawing goes through `redraw.sync()` (see `redrawView`).
 */
import {ensureNamespace, resolveColor} from './namespace'
import type {MdvContext, MdvNamespace, MdvState} from './namespace'
import {addAnchors} from '../shared/anchors'
import {emojinate} from '../shared/emoji'
import {stripFrontmatter} from '../shared/frontmatter'
import {renderToc} from '../shared/toc'
import {encodeUrls} from '../shared/url-encode'
import {runtimeUrl, sendMessage, withTimeout} from './messaging'
import {rewriteMermaidCodeBlocks} from './features/mermaid'
import {reportRealm} from './diagnostics'
import './features/prism'
import './features/autoreload'
import './features/scroll'

/**
 * The feature initialisation order.
 *
 * `mathjax` is not imported here — it is a separate bundle (`content/mathjax.js`),
 * injected before the vendor libraries, and it registers `mdv.features.mathjax`
 * itself.
 */
const FEATURE_ORDER = ['prism', 'mermaid', 'mathjax', 'scroll', 'autoreload'] as const

/** mithril's global object (injected by vendor/mithril.min.js). */
type Mithril = {
  mount(root: Element, view: unknown): unknown
  redraw: {
    (): void
    /** Synchronous redraw (mithril 2.x has it). */
    sync?: () => void
  }
  trust(html: string): unknown
  (selector: string, attrs?: unknown, ...children: unknown[]): unknown
}

const scope = globalThis as unknown as {m?: Mithril}

/** Characters to escape in the raw view. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'}[char] ?? char))
}

/**
 * Compile + post-process.
 *
 * Same order as the old implementation: the ToC is built **before** the anchors are
 * added — otherwise the headings inside the ToC would carry anchor links.
 */
export function buildHtml(state: MdvState): string {
  const mdv = ensureNamespace()
  const compiler = mdv.compilers[state.compiler]
  if (!compiler) {
    throw new Error('[markdown-viewer] no compiler available: ' + state.compiler)
  }
  const compilerOptions = (state[state.compiler] as Record<string, unknown> | undefined) ?? {}
  // GitHub Alerts are only enabled under the github themes: the `.markdown-alert*`
  // styles come from github-markdown-css, other themes have no such rules and would
  // render an unstyled box.
  const isGithubTheme = /github(-dark)?/.test(state.theme)
  const options = {
    ...compilerOptions,
    alerts: isGithubTheme && compilerOptions.alerts === true,
  }

  let html = compiler.create(options).compile(state.markdown)
  if (state.content?.emoji) html = emojinate(html)
  if (state.content?.mermaid) html = rewriteMermaidCodeBlocks(html)
  if (state.content?.toc) state.toc = renderToc(html)
  // Spaces in URLs are encoded **before** the anchors are added (upstream #242).
  return addAnchors(encodeUrls(html))
}

/** The view class: github themes use markdown-body, the rest markdown-theme. */
function themeClass(state: MdvState): string {
  const base = /github(-dark)?/.test(state.theme) ? 'markdown-body' : 'markdown-theme'
  const width = state.themes?.width
  return typeof width === 'string' && width !== 'auto' ? base + ' _width-' + width : base
}

/** The theme classes on the body — the theme CSS keys off them. */
function syncBodyClasses(state: MdvState): void {
  const body = document.body
  const stale = Array.from(body.classList).filter((name) => /^_theme|_color/.test(name))
  if (stale.length > 0) body.classList.remove(...stale)
  body.classList.add('_theme-' + state.theme, '_color-' + resolveColor(state))
  if (state.content?.toc) {
    body.classList.toggle('_toc-left', !state.raw)
  } else {
    body.classList.remove('_toc-left')
  }
}

/** The mithril view. */
function view(): unknown[] {
  const m = scope.m
  const state = ensureNamespace().state
  if (!m || !state || !state.html) return []

  const dom: unknown[] = []

  // Theme CSS. The `custom` theme has no file — its CSS is inlined as <style> below.
  if (state.theme !== 'custom') {
    dom.push(
      m('link#_theme', {
        rel: 'stylesheet',
        type: 'text/css',
        href: runtimeUrl('/themes/' + state.theme + '.css'),
      })
    )
  }

  const classes = themeClass(state)
  if (state.raw) {
    dom.push(
      m(
        '#_markdown',
        {class: classes},
        state.content?.syntax
          ? m.trust(
              '<pre class="language-md"><code class="language-md">' +
                escapeHtml(state.markdown) +
                '</code></pre>'
            )
          : m('pre#_markdown', state.markdown)
      )
    )
  } else {
    dom.push(m('#_html', {class: classes}, m.trust(state.html)))
  }

  if (state.content?.toc) {
    dom.push(m('#_toc.tex2jax-ignore', m.trust(state.toc)))
  }

  if (state.theme === 'custom') {
    dom.push(m('style', {type: 'text/css'}, state.custom?.theme ?? ''))
  }

  return dom
}

/** Mount the view into the body. */
function mount(): boolean {
  if (!scope.m) {
    console.error('[markdown-viewer] mithril is not loaded: vendor/mithril.min.js was not injected')
    return false
  }
  scope.m.mount(document.body, {view})
  return true
}

/**
 * The tab icon.
 *
 * The page's own favicon is replaced with the self-hosted one from the extension —
 * the old `content/index.js` did the same (the background changes the toolbar icon,
 * not the tab icon).
 */
function favicon(icon: string): void {
  const link = document.createElement('link')
  link.rel = 'icon'
  link.href = runtimeUrl('/icons/' + icon + '/16x16.png')
  document.head.appendChild(link)
}

/** Mount once the page has loaded (executeScript may run much earlier). */
function whenReady(): Promise<void> {
  if (document.readyState === 'complete') return Promise.resolve()
  return new Promise<void>((resolve) => {
    window.addEventListener('load', () => resolve(), {once: true})
  })
}

/**
 * Upper bound for a single feature (ms).
 *
 * **Required**: `scroll` runs after the renderers, and it is what flips `#_html`
 * from hidden to visible. A feature that **never settles** (not throws — hangs) makes
 * the `await` wait forever → `scroll` never runs → **the page stays white forever**.
 *
 * A real case: MathJax 4's accessibility worker cannot be created inside a content
 * script (`blob:null`), its `typesetPromise` gets stuck and the whole page stays
 * white — while the console shows a single worker NetworkError with no visible
 * relation to "white screen".
 */
const FEATURE_TIMEOUT = 10000

/**
 * Initialise the features one by one.
 *
 * Each feature gets its own try/catch **and a timeout**: one feature failing or
 * hanging must not take the chain down (a failure in mermaid / mathjax → scroll
 * never runs → the page stays invisible).
 */
async function applyFeatures(ctx: MdvContext): Promise<void> {
  const timings: string[] = []
  const totalStart = Date.now()

  for (const name of FEATURE_ORDER) {
    const feature = ctx.mdv.features[name]
    if (!feature) continue
    const started = Date.now()
    try {
      await withTimeout(
        Promise.resolve(feature.init(ctx)),
        FEATURE_TIMEOUT,
        'feature ' + name
      )
    } catch (err) {
      console.error('[markdown-viewer] feature ' + name + ' failed to initialise', err)
    } finally {
      timings.push(name + ' ' + (Date.now() - started) + 'ms')
    }
  }

  // When it is slow, show where the time went — "feels slow" and "knows which step
  // is slow" are two different things. Only printed when it really is slow
  // (> 500 ms), so it does not spam every page.
  const total = Date.now() - totalStart
  if (total > 500) {
    console.info('[markdown-viewer] feature timings: ' + timings.join(' / ') + ' (total ' + total + 'ms)')
  }
}

/**
 * Redraw the view **synchronously**.
 *
 * mithril's `redraw()` is **scheduled on rAF** and returns `undefined` — `await
 * render()` only waits for a **microtask**, the rAF callback (a macrotask) has not
 * run yet. The features would therefore work on the **old DOM**, and the next frame
 * would replace the contents of `#_html` → the freshly rendered mermaid SVGs /
 * typeset formulas / highlighting would be **wiped out**.
 *
 * The old implementation got away with it because its `setTimeout(…, 20/40/60)`
 * happened to let rAF finish first — **that was luck, not ordering** (rAF is paused
 * entirely in a background tab, and one frame can exceed 20 ms on a busy main thread).
 *
 * `redraw.sync()` is the synchronous redraw (mithril 2.x has it). When it is absent
 * the fallback is "wait for one frame" — falling back to a bare `redraw()` is **not**
 * an option, that is precisely where this bug came from.
 */
async function redrawView(): Promise<void> {
  const m = scope.m
  if (!m) return
  if (typeof m.redraw.sync === 'function') {
    m.redraw.sync()
    return
  }
  // Fallback: schedule a redraw, then wait one frame — rAF callbacks run in
  // registration order, mithril's runs first, so the DOM is current at the end of
  // that frame.
  m.redraw()
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve())
      return
    }
    setTimeout(resolve, 16)
  })
}

/**
 * Re-render the view and re-apply the features (**without recompiling**).
 *
 * Changing the theme / width / raw view goes through here — the markdown did not
 * change, recompiling the whole document would be wasted work. The features **must**
 * be re-applied though: mermaid has to redraw for the new theme, Prism has to switch
 * to the matching colour scheme.
 */
async function render(): Promise<void> {
  const mdv = ensureNamespace()
  const state = mdv.state
  if (!state) return
  syncBodyClasses(state)
  // Bring the DOM up to date first, then let the features work on the **new** DOM.
  await redrawView()
  await applyFeatures({state, mdv, update: true})
}

/**
 * The content changed: recompile → re-render the view + re-apply the features.
 *
 * Autoreload takes this path when it notices the file changed.
 */
async function update(): Promise<void> {
  const mdv = ensureNamespace()
  const state = mdv.state
  if (!state) return
  state.html = buildHtml(state)
  await render()
}

/** The reply to the boot message. */
type BootResponse = {
  markdown?: string
  state?: MdvState
}

/** Timeout of the boot message (ms). */
const BOOT_TIMEOUT = 5000

/** How many attempts. */
const BOOT_ATTEMPTS = 3

/**
 * Ask the background for the settings and the source, **with a timeout and retries**.
 *
 * ## Why a timeout is mandatory
 *
 * Without a timeout `sendMessage` **never settles** when the background does not
 * answer — `boot()` hangs on its first line, the page stays on the raw markdown, and
 * **the page console says nothing at all**: the "environment" log line is only
 * printed after mounting, so even that never appears.
 *
 * That is exactly the report: the background says "injected", the page is plain text,
 * the console is empty.
 *
 * Common reasons for a silent background: the MV3 event page was recycled (the
 * "Background event page was not terminated on idle" line in the user's log means it
 * **is** terminated the rest of the time), `fetch` of the source got stuck, or the
 * message router threw without calling `sendResponse`. None of that may leave the
 * page permanently stuck — **a hang is a hundred times harder to diagnose than an
 * error**.
 */
async function requestBoot(): Promise<BootResponse> {
  let lastError: unknown = new Error('[markdown-viewer] the boot message failed')
  for (let attempt = 1; attempt <= BOOT_ATTEMPTS; attempt++) {
    try {
      const response = await withTimeout(
        sendMessage<BootResponse>({message: 'boot'}),
        BOOT_TIMEOUT,
        'boot message'
      )
      if (response?.state) return response
      lastError = new Error('[markdown-viewer] the boot message did not return any settings')
    } catch (err) {
      lastError = err
    }
    const message = (lastError as {message?: string})?.message ?? String(lastError)
    console.warn(
      '[markdown-viewer] boot attempt ' + attempt + '/' + BOOT_ATTEMPTS + ' failed: ' + message
    )
    if (attempt < BOOT_ATTEMPTS) {
      await new Promise<void>((resolve) => setTimeout(resolve, 300 * attempt))
    }
  }
  throw lastError
}

/**
 * The **local fallback** for when the background cannot fetch the source.
 *
 * The content script lives in that document, so reading its own `<pre>` **needs no
 * host permission** — while the background's `fetch(file://…)` is rejected outright
 * by Firefox ("security error: content at … may not load or link to file://…"). That
 * fallback used to be the background running `executeScript` to read it — which
 * needs the host permission as well, so the fetch failed *and* the fallback failed:
 * empty markdown, empty page.
 *
 * Now the content script reads it itself: same document, always readable.
 */
function readPageText(): string {
  const text = document.querySelector('pre')?.textContent ?? ''
  if (text) {
    console.warn('[markdown-viewer] the background could not fetch the source; rendering the text from the page instead')
  }
  return text
}

async function boot(): Promise<void> {
  const response = await requestBoot()
  const state = response?.state
  if (!state) {
    throw new Error('[markdown-viewer] the boot message did not return any settings')
  }

  const markdown = response.markdown || readPageText()
  const front = stripFrontmatter(markdown)
  state.markdown = front.markdown
  if (front.title) document.title = front.title

  const mdv = ensureNamespace()
  // **Compute the html first, assign the state second**: the other way round, a
  // throwing `buildHtml` leaves a state without `html`, `view()` returns `[]` for it
  // and mithril empties the body → a blank page (the "the diagrams appeared, then
  // the page went empty" report).
  state.html = buildHtml(state)
  mdv.state = state

  await whenReady()
  favicon(state.icon)
  syncBodyClasses(state)
  if (!mount()) return

  // mithril's `mount()` renders **synchronously** (`render2(root, Vnode(component),
  // redraw)`), so the DOM is in place when it returns. The extra synchronous redraw
  // here exists so that "the DOM is always current" has exactly one owner
  // (redrawView).
  await redrawView()

  // **Facts about the environment** (once is enough, no spam).
  //
  // The content script runs in the extension's sandbox (with Xray vision on Firefox),
  // and plenty of third-party libraries (GWT/ELK inside mermaid, KaTeX, …) assume the
  // page's main world when they grab a global object — assumptions that do not
  // necessarily hold in the sandbox. Problems of that kind cannot be traced from the
  // error message alone, so print the facts.
  reportRealm('page boot', true)

  // **Safety valve: the page must become visible within a bounded time.**
  //
  // `#_html` is `visibility: hidden` in CSS, and the only thing that flips it back is
  // `reveal()` inside the `scroll` feature — which runs **after** the renderers. A
  // renderer that hangs (not throws) therefore leaves the page white with nothing in
  // the console. Measured: MathJax's `typesetPromise` never resolves in a Firefox
  // content script, and the white screen lasted until the chain's 10 s timeout.
  //
  // The content is already in the DOM after `redrawView()`, late diagrams / formulas
  // only keep filling it in. So reveal after 700 ms anyway — better to see "the
  // diagrams are still drawing" than a white page. (The styles landed via insertCSS
  // **before** the scripts were injected, so this is never an unstyled flash.)
  setTimeout(() => {
    const html = document.getElementById('_html')
    if (html && html.style.visibility !== 'visible') {
      console.warn('[markdown-viewer] rendering features took longer than 700ms; revealing the page now')
      html.style.visibility = 'visible'
    }
  }, 700)

  // The features work on the **latest** DOM: mermaid SVGs, MathJax formulas and
  // Prism highlighting are produced in this pass and are not wiped by the next
  // redraw.
  await applyFeatures({state, mdv, update: false})

  // **A positive signal**: when this line shows up in the page's Web Console the
  // extension really did take the page over. The success path used to be completely
  // silent — "it does nothing" came with an empty console, so "not installed" / "no
  // permission" / "no matching origin" were indistinguishable.
  console.info(
    '[markdown-viewer] rendered: ' +
      location.href +
      ' (compiler ' +
      state.compiler +
      ', theme ' +
      state.theme +
      ')'
  )
}

/**
 * Handle a message from the background.
 *
 * Exported so it can be **unit tested** — `listen()` only attaches it to
 * `chrome.runtime.onMessage`.
 *
 * ## ping must be answered
 *
 * The background's liveness probe sends `{message: 'ping'}`. **It has to be
 * answered** — otherwise the background sees the lastError "The message port closed
 * before a response was received", which cannot distinguish "there is no content
 * script at all" from "the content script is alive but does not answer", and the
 * probe would always return false (which is not what it wants to know).
 *
 * The other messages (theme / themes / raw / reload) are **not** answered — they do
 * not need a reply.
 */
export function handleMessage(
  request: unknown,
  _sender: unknown,
  sendResponse: (res?: unknown) => void,
): boolean | void {
  const req = request as {message?: string; theme?: string; themes?: unknown; raw?: boolean}
  // ping: the background's liveness probe. **Answer it first** — it has nothing to do
  // with whether the content script finished rendering.
  if (req.message === 'ping') {
    sendResponse({ok: true})
    return true
  }
  const state = ensureNamespace().state
  if (!state) return
  switch (req.message) {
    // None of these **recompile** — the markdown did not change, recompiling the
    // whole document would be wasted work. The view is redrawn and the features are
    // re-applied though (mermaid redraws for the new theme, Prism switches colours).
    case 'theme':
      state.theme = req.theme ?? state.theme
      safeRender()
      break
    case 'themes':
      state.themes = (req.themes as Record<string, unknown>) ?? state.themes
      safeRender()
      break
    case 'raw':
      state.raw = Boolean(req.raw)
      safeRender()
      break
    case 'reload':
      location.reload()
      break
    default:
      break
  }
}

/**
 * The background notifies the content script when a setting changes.
 *
 * **Cross-injection dedup**: the same document injected twice runs this twice, and
 * two listeners mean one `ping` is answered twice and one `theme` is handled twice.
 */
function listen(): void {
  const runtime = (
    globalThis as {
      chrome?: {
        runtime?: {
          onMessage?: {
            addListener(
              fn: (
                req: unknown,
                sender: unknown,
                sendResponse: (res?: unknown) => void,
              ) => boolean | void,
            ): void
          }
        }
      }
    }
  ).chrome?.runtime
  if (!runtime?.onMessage?.addListener) return
  const mdv = ensureNamespace()
  if (mdv.listening) return
  runtime.onMessage.addListener(handleMessage)
  mdv.listening = true
}

/** Trigger one redraw + re-application — a failure has to be reported, not become an unhandled rejection. */
function safeRender(): void {
  render().catch((err) => {
    console.error('[markdown-viewer] redraw failed', err)
  })
}

const mdv: MdvNamespace = ensureNamespace()
mdv.render = render
mdv.update = update

listen()

/**
 * Boot only once — **cross-injection dedup**.
 *
 * The background injects on both `loading` and `complete` (on Firefox an injection at
 * `loading` often does not land on the new document, so `complete` has to try again —
 * see `src/background/detect.ts`). `main.js` may therefore **run twice** in one
 * document.
 *
 * ⚠️ **The dedup marker must live on `mdv` (`globalThis`), not in module scope**:
 * every `executeScript` re-evaluates the whole bundle, so module-level variables are
 * reset and the "second run" looks like a first boot — it calls `boot()` and
 * `mount()` again. And in `boot()`, `mdv.state = state` used to happen **before**
 * `state.html = buildHtml(state)`, so if the second run threw while computing the
 * html (or simply had not finished), `view()` would read a state without `html`,
 * return `[]`, and mithril would empty the body → **the diagrams appear, then the
 * page goes blank**.
 *
 * The marker is cleared on failure so the next injection can still retry (locking up
 * after the first failure would be worse than booting twice).
 */
function bootOnce(): Promise<void> {
  const mdv = ensureNamespace()
  if (!mdv.boot) {
    mdv.boot = boot().catch((err) => {
      mdv.boot = undefined
      throw err
    })
  }
  return mdv.boot
}

// Only start inside a real extension environment — the build-time liveness assertion
// evaluates this file in a sandbox where there is no chrome, and it must not send
// messages there.
const chromeApi = (
  globalThis as {chrome?: {runtime?: {sendMessage?: unknown}}}
).chrome
if (chromeApi?.runtime) {
  bootOnce().catch((err) => {
    console.error('[markdown-viewer] boot failed', err)
  })
}
