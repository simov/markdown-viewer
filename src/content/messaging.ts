/**
 * Talking to the background / extension-internal URLs.
 *
 * The **callback** form is used instead of the Promise form: `chrome.runtime.sendMessage`
 * returns a Promise in Chrome but is callback-based in Firefox (only the `browser`
 * namespace returns Promises). The callback form works in both, so wrapping it in a
 * Promise gives one interface.
 *
 * Messages between the content script and the background:
 * - `boot`: ask for the markdown source and the settings on startup.
 * - `source`: ask for the (file://) file contents while autoreload polls.
 * - `prism`: ask the background to inject the syntax files of non-core languages
 *   (see features/prism.ts).
 */

type Runtime = {
  runtime?: {
    sendMessage?: (message: unknown, callback?: (response: unknown) => void) => unknown
    /** Reading it inside the callback is the only way to get error details in Chrome; skipping it logs an unchecked warning. */
    lastError?: {message?: string}
    getURL?: (path: string) => string
  }
}

/** An extension-internal URL. Without the chrome API (unit tests) the path is returned as-is. */
export function runtimeUrl(path: string): string {
  const api = (globalThis as {chrome?: Runtime}).chrome
  return api?.runtime?.getURL?.(path) ?? path
}

/** Send a message to the background and wait for its reply. */
export function sendMessage<T>(message: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const runtime = (globalThis as {chrome?: Runtime}).chrome?.runtime
    if (!runtime?.sendMessage) {
      reject(new Error('[markdown-viewer] chrome.runtime.sendMessage is not available'))
      return
    }
    runtime.sendMessage(message, (response: unknown) => {
      const error = runtime.lastError
      if (error) {
        reject(new Error(error.message ?? 'chrome.runtime.sendMessage failed'))
        return
      }
      resolve(response as T)
    })
  })
}

/**
 * Put a timeout on a Promise.
 *
 * **A timeout is mandatory**: when the background's message router has no matching
 * branch (or fails internally), `sendResponse` never arrives — the `sendMessage`
 * Promise never settles and the whole initialisation chain stops right there (scroll
 * restoration never runs → the page stays invisible).
 *
 * On timeout it rejects; the caller decides what to do — a fallback has to be explicit
 * and logged.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(label + ' timed out (' + ms + 'ms)'))
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}
