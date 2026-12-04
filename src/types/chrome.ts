/**
 * The types and accessor for the extension API (`chrome.*`) — **background only**.
 *
 * Only the APIs the background actually uses are declared. The background runs in a
 * service worker (Chrome) or an event page (Firefox); the API surface is the same on both,
 * so one declaration is enough. The content-script side declares its own types in
 * `src/content/messaging.ts`.
 *
 * Everything uses the **callback** form rather than the Promise form: `chrome.*` is
 * callback-based in Firefox (`browser.*` is the Promise one), and the callback form works
 * in both.
 *
 * The accessor reads from `globalThis`, so a unit test can swap out `globalThis.chrome`
 * entirely, and the build-time liveness assertion can inject a minimal stub.
 */

/** The argument of `chrome.scripting.executeScript`. */
export type ChromeScriptInjection = {
  target: {tabId: number}
  files?: string[]
  func?: () => unknown
  injectImmediately?: boolean
}

export type ChromeApi = {
  /**
   * Firefox 153+ only: a way to ask about local file access.
   *
   * Since Firefox 153 `file://` access is a **separate permission that is off by
   * default** (the "Access local files on your computer" switch on the about:addons
   * permissions page). This API lets us **ask** whether the user granted it — Chrome has
   * no such API (it is the "Allow access to file URLs" switch on the chrome://extensions
   * details page), so it is **optional**: absent means "cannot tell", not "not granted".
   */
  extension?: {
    isAllowedFileSchemeAccess?: () => Promise<boolean>
  }
  storage: {
    sync: {
      /** `keys` of null means "everything". */
      get(keys: null, callback: (items: Record<string, any>) => void): void
      set(items: Record<string, any>, callback: () => void): void
    }
    onChanged: {
      addListener(
        listener: (changes: Record<string, {newValue?: unknown}>, areaName: string) => void,
      ): void
    }
  }
  scripting: {
    executeScript(injection: ChromeScriptInjection): Promise<{result?: unknown}[]>
    insertCSS(injection: {target: {tabId: number}, files: string[]}): Promise<void>
  }
  permissions: {
    getAll(callback: (permissions: {permissions?: string[], origins?: string[]}) => void): void
    remove(permissions: {origins: string[]}, callback: (removed: boolean) => void): void
  }
  tabs: {
    onUpdated: {
      addListener(
        fn: (tabId: number, changeInfo: {status?: string}, tab: {url?: string}) => void,
      ): void
    }
    sendMessage(tabId: number, message: unknown, callback?: (response: unknown) => void): void
    query(
      query: {active: boolean, currentWindow: boolean},
      callback: (tabs: {id?: number}[]) => void,
    ): void
    /** Reload a tab. The old wakeup-reload path used it — nothing should call it now. */
    reload(tabId: number): void
  }
  runtime: {
    onMessage: {
      addListener(
        fn: (req: any, sender: any, sendResponse: (res?: any) => void) => boolean | void,
      ): void
    }
    getURL(path: string): string
    /** Open the extension's options page. Firefox 55+ and Chrome both have it. */
    openOptionsPage?: () => void
    /** Only set during a callback. Reading it is what silences Chrome's "Unchecked runtime.lastError" warning. */
    lastError?: {message?: string}
  }
  action: {
    setIcon(details: {path: Record<string, string>}, callback?: () => void): void
  }
}

/**
 * The global chrome API.
 *
 * Throws outside an extension environment — without it the background can do nothing, and
 * **silently** returning an empty object only postpones the failure to some unrelated
 * place.
 */
export function chromeApi(): ChromeApi {
  const api = (globalThis as {chrome?: ChromeApi}).chrome
  if (!api) {
    throw new Error('[markdown-viewer] the chrome API is not available')
  }
  return api
}
