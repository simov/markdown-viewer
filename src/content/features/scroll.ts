/**
 * Saving and restoring the scroll position.
 *
 * Ported from the old `content/scroll.js`, but **the three polling loops are gone**:
 *
 * - "code highlighting finished" (40 ms): highlighting belongs to the prism feature,
 *   which runs earlier in the chain, so by the time scrolling happens it is long done.
 * - "the mermaid SVG count matches": mermaid rendering belongs to the mermaid feature,
 *   also earlier in the chain.
 * - "`mj.loaded`": **that global never existed in the old architecture** — it was
 *   defined by the old `content/mathjax.js` itself (`var mj = {loaded: false, …}`).
 *   There is no `mj` any more, so copying that poll would **wait forever**, and the
 *   visibility of `#_html` was set inside that poll's callback → **the page would stay
 *   invisible forever**.
 *
 * Only two things are waited for now: stylesheets and images (images at most 500 ms,
 * same as before).
 *
 * The scroll position lives in `localStorage`; when the page cannot use it (an opaque
 * origin on `file://`, a sandboxed iframe) it falls back to `chrome.storage.local`.
 */
import {registerFeature} from '../namespace'
import type {MdvContext} from '../namespace'

/** Prefix for the page's main scroll position. */
const SCROLL_PREFIX = 'md-'
/** Prefix for the table of contents scroll position. */
const TOC_PREFIX = 'md-toc-'

/** How long images are waited for (ms). Same as before. */
const IMAGE_TIMEOUT = 500
/** How long stylesheets are waited for (ms). The old code had no bound, so a stylesheet that never arrived meant waiting forever. */
const STYLE_TIMEOUT = 2000

/**
 * The listener is attached only once.
 *
 * Module-level state is safe here: this module is bundled only into
 * `content/main.js`, one instance per page — it is not cross-bundle shared state (only
 * that has to live on `globalThis.mdv`).
 */
let listening = false

/** chrome.storage.local — the fallback when the page cannot use localStorage. */
function storageLocal():
  | {
      get(key: string, callback: (items: Record<string, unknown>) => void): void
      set(items: Record<string, unknown>): void
    }
  | undefined {
  return (
    globalThis as {
      chrome?: {
        storage?: {
          local?: {
            get(key: string, callback: (items: Record<string, unknown>) => void): void
            set(items: Record<string, unknown>): void
          }
        }
      }
    }
  ).chrome?.storage?.local
}

/** The storage key: prefix + page origin + path. */
function storageKey(prefix: string): string {
  return prefix + location.origin + location.pathname
}

/**
 * Wait for the stylesheets to load.
 *
 * Until they do, the page height is wrong and a restored scroll position lands in the
 * wrong place. But they may also never arrive (`insertCSS` failed, the page has none) —
 * so wait up to a bound, then continue (and say so) instead of waiting forever.
 */
function waitForStyles(): Promise<void> {
  if (document.styleSheets.length > 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (document.styleSheets.length > 0) {
        clearInterval(timer)
        resolve()
        return
      }
      if (Date.now() - started >= STYLE_TIMEOUT) {
        clearInterval(timer)
        console.warn(
          '[markdown-viewer] scroll: the stylesheet did not load within ' +
            STYLE_TIMEOUT + 'ms, continuing as if there were none'
        )
        resolve()
      }
    }, 50)
  })
}

/** Wait for the images to load (at most IMAGE_TIMEOUT ms). */
function waitForImages(): Promise<void> {
  const images = Array.from(document.querySelectorAll('img'))
  if (images.length === 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let loaded = 0
    for (const image of images) {
      image.addEventListener(
        'load',
        () => {
          if (++loaded === images.length) resolve()
        },
        {once: true}
      )
    }
    // A failed image (404, broken link) never fires `load` — this bound covers it.
    setTimeout(resolve, IMAGE_TIMEOUT)
  })
}

/**
 * The page's real scrolling container.
 *
 * In standards mode that is `html`; in quirks mode (and in some browsers) it is `body`.
 * The old implementation probed by "set scrollTop=1 and see whether it sticks", copied
 * here.
 *
 * **Probe only once**: probing resets scrollTop, so probing repeatedly makes the page
 * jump before the position is restored (the position is read back asynchronously, so
 * that jump is visible).
 */
let container: HTMLElement | null = null

function scrollContainer(): HTMLElement {
  if (container) return container
  const html = document.documentElement
  html.scrollTop = 1
  if (html.scrollTop) {
    html.scrollTop = 0
    container = html
  } else {
    container = document.body
  }
  return container
}

/** Restore a saved scroll position; leave it alone when there is none. */
function restore(container: HTMLElement, prefix: string, offset?: number): void {
  if (offset !== undefined) {
    container.scrollTop = offset
    return
  }
  const key = storageKey(prefix)
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return
    const value = parseInt(raw)
    if (Number.isFinite(value)) container.scrollTop = value
  } catch (err) {
    // The page cannot use localStorage (an opaque origin on file://, a sandboxed iframe).
    storageLocal()?.get(key, (res) => {
      const value = parseInt(String(res[key] ?? ''))
      if (Number.isFinite(value)) container.scrollTop = value
    })
  }
}

/** Store the position while scrolling (debounced by 100 ms, same as before). */
function watch(container: HTMLElement, prefix: string): void {
  const listener = /html|body/i.test(container.nodeName) ? window : container
  let timer: ReturnType<typeof setTimeout> | null = null
  listener.addEventListener('scroll', () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      const key = storageKey(prefix)
      try {
        localStorage.setItem(key, String(container.scrollTop))
      } catch (err) {
        storageLocal()?.set({[key]: container.scrollTop})
      }
    }, 100)
  })
}

/**
 * Visibility of the page and the table of contents — both are hidden by CSS by default
 * and only shown once the position has been restored.
 *
 * **Not finding the element has to be reported**: this is the only switch that decides
 * whether the page can be seen at all, and a silent failure looks like a **white
 * screen** with nothing in the console.
 */
function reveal(raw: boolean): void {
  const html = document.getElementById('_html')
  if (html) {
    html.style.visibility = 'visible'
  } else {
    console.warn(
      '[markdown-viewer] scroll: #_html not found, the page will stay invisible ' +
        '(white screen) - reveal() ran before the mount'
    )
  }
  const toc = document.getElementById('_toc')
  // The raw view has no ToC content, so the ToC stays hidden.
  if (toc && !raw) toc.style.visibility = 'visible'
}

export async function init(ctx: MdvContext): Promise<void> {
  const state = ctx.state

  // The raw view has no ToC content — hide it (CSS hides `#_toc` by default, but it has
  // to be able to reappear when switching back, hence the explicit note here).
  const toc = document.getElementById('_toc')
  if (toc && state.raw) toc.style.visibility = 'hidden'

  try {
    await waitForStyles()
    await waitForImages()

    const container = scrollContainer()

    // Only the first render jumps to the anchor in `location.hash`; an update keeps the
    // user's current position.
    const target =
      !ctx.update && location.hash ? document.getElementById(location.hash.slice(1)) : null
    if (target) {
      restore(container, SCROLL_PREFIX, target.offsetTop)
    } else {
      restore(container, SCROLL_PREFIX)
    }

    if (state.content?.toc && toc) {
      setTimeout(() => restore(toc, TOC_PREFIX), 10)
    }

    if (!listening) {
      listening = true
      watch(container, SCROLL_PREFIX)
      if (state.content?.toc && toc) {
        setTimeout(() => watch(toc, TOC_PREFIX), 10)
      }
    }
  } finally {
    // The page is revealed whether or not the restore succeeded — otherwise the user
    // sees a blank screen.
    reveal(Boolean(state.raw))
  }
}

registerFeature('scroll', {init})
