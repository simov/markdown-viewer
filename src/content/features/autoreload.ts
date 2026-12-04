/**
 * Autoreload: the file changed, the page follows.
 *
 * Ported from the old `content/autoreload.js`, but as **plain polling** — the old
 * implementation relied on a `webRequest` hook in the background pushing changes (that
 * whole mechanism is gone, see §6.9); here it simply checks the file contents at a
 * fixed interval.
 *
 * - `file://`: ask the background for the content (the background has the `file:///*`
 *   permission, the content script does not).
 * - `http(s)`: `fetch` directly, with a timestamp to bypass the cache.
 *
 * When the content changed it recompiles and re-renders (`mdv.update()`).
 */
import {registerFeature} from '../namespace'
import type {MdvContext} from '../namespace'
import {sendMessage} from '../messaging'
import {stripFrontmatter} from '../../shared/frontmatter'

/** Poll interval (ms). Same as the old implementation. */
const INTERVAL = 1000

/**
 * The polling timer.
 *
 * Module-level state is safe here: this module is bundled only into
 * `content/main.js`, one instance per page. `init` is called repeatedly (a content
 * change or a theme change re-applies every feature), so this has to guarantee that a
 * **second timer is never started**.
 */
let timer: ReturnType<typeof setInterval> | null = null

/** The reply to the background's `source` message. */
type SourceResponse = {
  ok?: boolean
  markdown?: string
  error?: string
}

/**
 * A URL that bypasses the cache.
 *
 * When the page URL **already has a query string**, `&` has to be used — with `?` it
 * becomes `http://host/page?a=1?preventCache=123`, the timestamp lands inside the value
 * of `a` and the cache buster does nothing. The query string goes before the `#`.
 */
export function cacheBustedUrl(href: string, stamp: number): string {
  const hashIndex = href.indexOf('#')
  const hash = hashIndex === -1 ? '' : href.slice(hashIndex)
  const base = hashIndex === -1 ? href : href.slice(0, hashIndex)
  const separator = base.includes('?') ? '&' : '?'
  return base + separator + 'preventCache=' + stamp + hash
}

/**
 * Report the same error only once.
 *
 * Autoreload polls every second. Printing the same failure every time would produce 60
 * identical lines a minute and drown the real error. Reset when the state changes (see
 * `reported = null` below).
 */
let reported: string | null = null

/** Report again only when the error text **changed**. */
function reportOnce(message: string): void {
  if (reported === message) return
  reported = message
  console.error(message)
}

/** Fetch the current contents of the file. Returns null (and says so) on failure. */
async function fetchSource(): Promise<string | null> {
  if (location.protocol === 'file:') {
    const res = await sendMessage<SourceResponse>({message: 'source'})
    if (res?.ok === false) {
      reportOnce(
        '[markdown-viewer] autoreload: the background could not read the file' +
          (res.error ? ' - ' + res.error : '')
      )
      return null
    }
    // Success **without content** counts as a failure: treating it as an empty string
    // would keep the baseline empty, so every poll re-reads the baseline → the file
    // never "changes" → autoreload silently does nothing.
    if (typeof res?.markdown !== 'string') {
      reportOnce('[markdown-viewer] autoreload: the background returned no content')
      return null
    }
    reported = null
    return res.markdown
  }

  const response = await fetch(cacheBustedUrl(location.href, Date.now()), {
    cache: 'no-store',
  })
  if (!response.ok) {
    reportOnce('[markdown-viewer] autoreload: could not read the file - HTTP ' + response.status)
    return null
  }
  reported = null
  return await response.text()
}

/** Re-render when the content changed. */
async function poll(ctx: MdvContext): Promise<void> {
  const source = await fetchSource()
  if (source === null) return

  // The baseline is **what is currently on screen** (`ctx.state.markdown`), not "what
  // the first network read returned". A file edited during the second between boot and
  // the first poll would otherwise be missed silently (the page keeps showing the old
  // content until the next edit).
  const front = stripFrontmatter(source)
  const titleChanged = front.title !== undefined && front.title !== document.title
  if (front.markdown === ctx.state.markdown && !titleChanged) return

  ctx.state.markdown = front.markdown
  if (front.title) document.title = front.title

  await ctx.mdv.update()
}

export async function init(ctx: MdvContext): Promise<void> {
  if (!ctx.state.content?.autoreload) return
  // Already polling — do not start a second timer.
  if (timer !== null) return

  const tick = async () => {
    try {
      await poll(ctx)
    } catch (err) {
      console.error('[markdown-viewer] autoreload: polling failed', err)
      // Without content there is nothing left to poll (same as the old
      // implementation): stop the timer instead of flooding the console.
      stop()
    }
  }

  timer = setInterval(() => void tick(), INTERVAL)
  await tick()
}

/** Stop polling. */
function stop(): void {
  if (timer === null) return
  clearInterval(timer)
  timer = null
}

registerFeature('autoreload', {init})
