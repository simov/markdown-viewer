/**
 * The mermaid 12 renderer.
 *
 * mermaid and panzoom are globals injected as classic scripts
 * (`vendor/mermaid.min.js` → `mermaid`, `vendor/panzoom.min.js` → `Panzoom`) and are
 * never imported at runtime: extension runtime code cannot use dynamic import, and the
 * ESM entry of the npm packages is not what should be shipped into a content script.
 * The `import type` below only takes types and is erased at compile time.
 *
 * The theme mapping follows the old implementation: dark → `dark`, light → `default`.
 * mermaid 10's `mermaid.init()` has been removed; `mermaid.run()` is used here.
 *
 * A diagram's source is stored on the node's `data-source` before rendering: mermaid
 * replaces the node's content with an SVG afterwards, so the original text is gone — a
 * redraw (theme change) can only restore it from `data-source`.
 */
import type {MermaidConfig, RunOptions} from 'mermaid'
import {prefersDark, registerFeature, themeColor} from '../namespace'
import type {MdvContext} from '../namespace'
import {reportRealm} from '../diagnostics'

/** The theme names mermaid accepts. */
export type MermaidTheme = 'dark' | 'default'

/** The light/dark mode of a theme (the `color` of each theme in theme-specs). */
export type ThemeColor = 'light' | 'dark' | 'auto'

/** The resolved mode (`auto` expanded by the caller from the system preference). */
export type ResolvedColor = 'light' | 'dark'

/** Mode → mermaid theme name. */
const mermaidThemeOf = (color: ResolvedColor): MermaidTheme =>
  color === 'dark' ? 'dark' : 'default'

/**
 * A theme's mode → mermaid theme name.
 *
 * `prefersDark` is passed in by the caller (a content script reads matchMedia); the
 * function itself never touches `window` — that keeps it unit testable.
 */
export function resolveMermaidTheme(color: ThemeColor, prefersDark: boolean): MermaidTheme {
  return mermaidThemeOf(color === 'auto' ? (prefersDark ? 'dark' : 'light') : color)
}

/**
 * Whether the node already holds a rendered SVG.
 *
 * mermaid puts the SVG back into the node, and at that point the node's text is the
 * SVG's text (garbage), not the diagram source. There is no DOM in every environment, so
 * the call is optional — not available counts as "no".
 */
const hasRenderedSvg = (node: HTMLElement): boolean => Boolean(node.querySelector?.('svg'))

/**
 * Store each diagram's source in `data-source`.
 *
 * Must run **before** mermaid renders: afterwards the node only holds the SVG and the
 * original text is gone. Nodes that already have a `data-source` are left alone — a
 * redraw reads the source back from there and it must not be overwritten by the previous
 * round's SVG.
 *
 * Nodes that are already rendered SVG *and* have no `data-source` are skipped too: the
 * source is lost, the current text is the SVG's text (garbage), and storing it would
 * poison every later redraw. Those nodes are reported by the guard at the call site.
 */
export function captureDiagramSources(nodes: HTMLElement[]): void {
  for (const node of nodes) {
    if (node.getAttribute('data-source') !== null) continue
    if (hasRenderedSvg(node)) continue
    node.setAttribute('data-source', node.textContent ?? '')
  }
}

/** The result of reading a diagram's source. */
export type DiagramSource = {
  /** Whether the source was captured (the node has a `data-source`). */
  captured: boolean
  /** The source text (the `data-source` value when captured; otherwise the node text as a fallback). */
  text: string
}

/**
 * Read a diagram's source, keeping "never captured" and "captured but empty" apart.
 *
 * - `captured: true`: the node has a `data-source` (`text` may be an empty string — the
 *   diagram really is empty)
 * - `captured: false`: the source was never captured and `text` is only the node's
 *   current text as a fallback (after rendering the node holds just the SVG, so what is
 *   read here is the SVG's text — garbage)
 */
export function readDiagramSourceState(node: HTMLElement): DiagramSource {
  const captured = node.getAttribute('data-source')
  if (captured !== null) return {captured: true, text: captured}
  return {captured: false, text: node.textContent ?? ''}
}

/** Read a diagram's source: prefer `data-source`, fall back to the node text. */
export function readDiagramSource(node: HTMLElement): string {
  return readDiagramSourceState(node).text
}

type MermaidApi = {
  initialize(config: MermaidConfig): void
  run(options?: RunOptions): Promise<void>
}

type PanzoomInstance = {
  zoomWithWheel(event: WheelEvent): void
}

type PanzoomConstructor = new (
  element: Element,
  options?: {canvas?: boolean}
) => PanzoomInstance

const scope = globalThis as unknown as {
  mermaid?: MermaidApi
  Panzoom?: PanzoomConstructor
}

/**
 * Attach panzoom (zoom / pan) to a rendered SVG.
 *
 * mermaid puts the SVG back into the node, and the SVG's id is the one
 * `postRenderCallback` receives. Wheel zoom requires holding Shift — without it the wheel
 * scrolls the page as usual (same as the old implementation).
 *
 * A failure to attach has to be reported: if zoom/pan is silently dropped the user just
 * thinks "it is broken" and cannot find out why. Every failure path here warns.
 */
const attachPanzoom = (id: string): void => {
  const svg = document.getElementById(id)
  if (!svg) {
    console.warn(
      `[markdown-viewer] mermaid: no SVG with id ${id}, zoom/pan was not attached`
    )
    return
  }
  const Panzoom = scope.Panzoom
  if (!Panzoom) throw new Error('Panzoom is not loaded: vendor/panzoom.min.js was not injected')
  // The listener goes on the SVG's container: the SVG itself may not be the wheel event
  // target (panzoom's canvas mode lays a canvas over the container).
  //
  // **The parent check must come before `new Panzoom(...)`**: panzoom's canvas mode needs
  // `element.parentNode`, and without a parent the constructor is where it fails — with
  // the check after the constructor that warning can never fire, while a Panzoom instance
  // has already been created and thrown away.
  const container = svg.parentElement
  if (!container) {
    console.warn(
      `[markdown-viewer] mermaid: the SVG (id=${id}) has no parent element, wheel zoom was not attached`
    )
    return
  }
  const panzoom = new Panzoom(svg, {canvas: true})
  container.addEventListener('wheel', (event) => {
    if (!event.shiftKey) return
    panzoom.zoomWithWheel(event)
  })
}

/**
 * Turn a mermaid error object into a sentence a human can read.
 *
 * mermaid throws a `DetailedError` (with `str` / `message` / `hash` fields), and a plain
 * `console.error(err)` shows `[object Object]` in the console — **you cannot tell what
 * went wrong**. This flattens the fields out.
 */
export function describeMermaidError(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err)
  const e = err as {str?: unknown; message?: unknown; error?: unknown; hash?: unknown}
  const parts: string[] = []
  if (typeof e.str === 'string' && e.str) parts.push(e.str)
  if (typeof e.message === 'string' && e.message && e.message !== e.str) {
    parts.push(e.message)
  }
  if (e.error instanceof Error && e.error.message) parts.push(e.error.message)
  if (!parts.length && typeof e.hash === 'string') parts.push(e.hash)
  return parts.join(' | ') || String(err)
}

export type MermaidRenderer = {
  render(nodes: HTMLElement[], theme: ResolvedColor): Promise<void>
}

/**
 * Create a mermaid renderer.
 *
 * `render` takes an **already resolved** mode (`auto` is expanded by the content script
 * from matchMedia); the mermaid theme name is mapped inside — the same mapping
 * `resolveMermaidTheme` uses (that one adds the `auto` expansion, with `prefersDark`
 * supplied by the caller).
 */
export function createMermaidRenderer(): MermaidRenderer {
  return {
    render: async (nodes, theme) => {
      const mermaid = scope.mermaid
      if (!mermaid) throw new Error('mermaid is not loaded: vendor/mermaid.min.js was not injected')

      // Put the source back into the node before redrawing, and clear mermaid's
      // "processed" marker — `run()` skips nodes that carry `data-processed`.
      for (const node of nodes) {
        const source = readDiagramSourceState(node)
        if (!source.captured && hasRenderedSvg(node)) {
          // "Never captured": the node has no `data-source` and its content is already
          // the SVG from a previous round. Its `textContent` is the SVG's text (garbage),
          // and redrawing from it would certainly be wrong. Report it instead of
          // degrading silently — keep the previous rendering and let mermaid skip this
          // node.
          console.warn(
            '[markdown-viewer] mermaid: the diagram source was never captured ' +
              '(the node has no data-source) and the content is already rendered SVG - ' +
              'the original cannot be restored, keeping the previous rendering'
          )
          continue
        }
        node.textContent = source.text
        node.removeAttribute('data-processed')
      }
      captureDiagramSources(nodes)

      mermaid.initialize({
        theme: mermaidThemeOf(theme),
        startOnLoad: false,
        securityLevel: 'strict',
      })

      // **Render diagram by diagram**, not one `mermaid.run({nodes})`.
      //
      // mermaid's `run()` does render them one by one internally (on error it collects
      // via `handleError` and continues, then `throw errors[0]` at the **end**) — so one
      // broken diagram does not stop the others. The cost of relying on that is:
      //
      // 1. the console only keeps a single "mermaid failed to initialise" — **you cannot
      //    tell which diagram**;
      // 2. the thrown `errors[0]` is the **first** broken diagram's error, the rest are
      //    swallowed;
      // 3. the whole feature is judged failed, which affects the features after it
      //    (scroll restoration, …).
      //
      // Calling `run({nodes: [node]})` per diagram **isolates a failure to one diagram**:
      // the good ones render as usual, the broken one is reported on its own (with its
      // index and first line), and it **no longer throws** — one bad diagram must not
      // stall the rest of the page.
      let ok = 0
      const failed: string[] = []
      for (const [i, node] of nodes.entries()) {
        const head = (node.getAttribute('data-source') ?? '').split('\n')[0].trim()
        try {
          await mermaid.run({nodes: [node], postRenderCallback: attachPanzoom})
          ok++
        } catch (err) {
          failed.push('diagram ' + (i + 1) + ' (' + head + ')')
          console.error(
            '[markdown-viewer] mermaid: diagram ' +
              (i + 1) +
              ' failed to render: ' +
              head +
              ' - ' +
              describeMermaidError(err),
            err
          )
        }
      }

      if (failed.length) {
        console.error(
          '[markdown-viewer] mermaid: ' +
            failed.length +
            ' diagram(s) failed to render (' +
            failed.join(', ') +
            '), ' +
            ok +
            ' succeeded'
        )
        // A diagram that does not render usually has its root cause in the **runtime
        // environment** (the Xray vision of a Firefox extension sandbox, the extension
        // CSP, how the GWT code inside mermaid grabs the global object). Print those
        // facts — debugging turns from guessing into looking.
        reportRealm('mermaid failed to render a diagram')
      } else {
        console.info('[markdown-viewer] mermaid: ' + ok + ' diagrams rendered successfully')
      }
    },
  }
}

/**
 * Rewrite `<code class="language-mermaid">` into `<code class="mermaid">`.
 *
 * **Only the class attribute itself is touched**: it does not depend on a hard-coded
 * `<pre><code class="mermaid">…</code></pre>` structure — the three compilers produce
 * different structures, so a hard-coded one is bound to mismatch (which is exactly what
 * the old `content/mermaid.js` got wrong).
 *
 * `mmd` is a common alias for mermaid and is handled too.
 */
export function rewriteMermaidCodeBlocks(html: string): string {
  return html.replace(/<code class="language-(?:mermaid|mmd)"/gi, '<code class="mermaid"')
}

/**
 * Render the diagrams on the page.
 *
 * A diagram's source is stored in the node's `data-source` before rendering
 * (`captureDiagramSources`) and read back from there on a redraw — it **cannot** be
 * reverse-engineered from the rendered SVG (the source is gone by then).
 * `createMermaidRenderer().render()` implements that logic.
 *
 * `mermaid.run()` **does throw** on a diagram with a syntax error. It is not swallowed
 * here — main.ts wraps every feature in a try/catch, so the error reaches the console
 * without breaking the whole initialisation chain (otherwise the scroll restoration that
 * follows never runs and the page stays invisible forever).
 */
export async function init(ctx: MdvContext): Promise<void> {
  const state = ctx.state
  if (!state.content?.mermaid) return

  if (!scope.mermaid) {
    console.error('[markdown-viewer] mermaid is not loaded: vendor/mermaid.min.js was not injected')
    return
  }

  const nodes = Array.from(document.querySelectorAll('code.mermaid')) as HTMLElement[]
  if (nodes.length === 0) return

  const dark = prefersDark()
  // resolveMermaidTheme maps the theme's mode (including the `auto` expansion) to a
  // mermaid theme name.
  const theme = resolveMermaidTheme(themeColor(state), dark)
  // The renderer takes the resolved mode — one-to-one with the theme name (dark ↔ dark,
  // default ↔ light).
  const color: ResolvedColor = theme === 'dark' ? 'dark' : 'light'

  const renderer = createMermaidRenderer()
  await renderer.render(nodes, color)
}

registerFeature('mermaid', {init})
