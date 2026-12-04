/**
 * A fake chrome API for the background unit tests.
 *
 * Every background module reads its API off `globalThis.chrome`, so a test only has to replace
 * `globalThis.chrome` as a whole — no injection parameters have to be added to the modules
 * (which would distort production code into a shape that exists for the tests).
 */
import type {ChromeApi, ChromeScriptInjection} from '../../src/types/chrome'

export type FakeChrome = {
  api: ChromeApi
  /** The recorded calls — used to assert "what the background actually did". */
  calls: {
    executeScript: ChromeScriptInjection[]
    insertCSS: {target: {tabId: number}, files: string[]}[]
    sendMessage: {tabId: number, message: unknown}[]
    setIcon: {path: Record<string, string>}[]
    storageSet: Record<string, any>[]
    reload: number[]
    permissionsRemoved: string[][]
  }
  /** The listeners that were registered. */
  listeners: {
    tabs: ((tabId: number, info: {status?: string}, tab: {url?: string}) => void)[]
    messages: ((req: any, sender: any, sendResponse: (res?: any) => void) => boolean | void)[]
    storageChanged: ((changes: Record<string, {newValue?: unknown}>, areaName: string) => void)[]
  }
  /** The stored values (what storage.sync.get returns). */
  stored: Record<string, any>
  /** The return value of executeScript — the content-type probe relies on it. */
  scriptResult: unknown
  /** executeScript throws (missing permission / restricted page). */
  scriptError?: Error
  /**
   * Make executeScript throw for **one specific file** only.
   *
   * This really happened on Firefox: `/vendor/mathjax/tex-mml-chtml.js` threw and
   * `/content/main.js`, which comes after it, was never executed. Used to assert "one bad file
   * does not take the whole chain down".
   */
  scriptErrorFor?: string
  /** Whether sendMessage has a receiver. */
  hasReceiver: boolean
  /**
   * The **reply** of `tabs.sendMessage` (what the content script returns).
   *
   * `{ok: true}` by default — having a receiver means it **answered** (a real content script
   * replies `{ok: true}` to a ping, see `handleMessage` in `src/content/main.ts`).
   * Setting it to `undefined` means the receiver is there but **does not answer** (in real
   * Chrome lastError is then "The message port closed before a response was received").
   *
   * The background's `ping` judges "was a reply received", not "was there a lastError".
   */
  sendMessageResponse: unknown
  /** How many milliseconds storage.sync.get waits before calling back (slow storage / races). */
  storageDelay?: number
  /** The result of tabs.query. */
  activeTabs: {id?: number}[]
  /** The granted host permissions (patterns, e.g. `https://example.com/*`). */
  grantedOrigins: string[]
  /** The other granted permissions. */
  grantedPermissions: string[]
  /** The return value of `permissions.remove` (false = not revoked). */
  permissionsRemoveResult: boolean
}

export type FakeChromeOptions = {
  /** What storage.sync.get returns. */
  stored?: Record<string, any>
  /** The return value of executeScript. */
  scriptResult?: unknown
  /** executeScript throws (missing permission / restricted page). */
  scriptError?: Error
  /** executeScript throws (missing permission / restricted page). */
  scriptErrorFor?: string
  /** Whether sendMessage has a receiver (by default it does, without erroring). */
  hasReceiver?: boolean
  /**
   * The reply of `tabs.sendMessage`.
   *
   * `{ok: true}` by default — having a receiver means it answered. Only an explicit
   * `undefined` means "the receiver is there but does not answer".
   */
  sendMessageResponse?: unknown
  /** How many milliseconds storage.sync.get waits before calling back (slow storage / races). */
  storageDelay?: number
  /** The granted host permissions (patterns). */
  grantedOrigins?: string[]
  /** The other granted permissions. */
  grantedPermissions?: string[]
  /**
   * The return value of `permissions.remove`.
   *
   * true (revoked) by default. false simulates "cannot be revoked" — the permission stays where
   * it is, and the caller must treat that as a failure, not a success (upstream #287).
   */
  permissionsRemoveResult?: boolean
  /** The implementation of runtime.getURL (a fake extension URL by default). */
  getURL?: (path: string) => string
}

export function createFakeChrome(options: FakeChromeOptions = {}): FakeChrome {
  const fake: FakeChrome = {
    api: undefined as unknown as ChromeApi,
    calls: {
      executeScript: [],
      insertCSS: [],
      sendMessage: [],
      setIcon: [],
      storageSet: [],
      reload: [],
      permissionsRemoved: [],
    },
    listeners: {tabs: [], messages: [], storageChanged: []},
    stored: options.stored ?? {},
    scriptResult: options.scriptResult,
    scriptError: options.scriptError,
    scriptErrorFor: options.scriptErrorFor,
    hasReceiver: options.hasReceiver ?? true,
    // A receiver means it answered. Only an explicit undefined means "there but silent".
    sendMessageResponse:
      'sendMessageResponse' in options ? options.sendMessageResponse : {ok: true},
    storageDelay: options.storageDelay,
    activeTabs: [{id: 1}],
    grantedOrigins: options.grantedOrigins ?? [],
    grantedPermissions: options.grantedPermissions ?? [],
    permissionsRemoveResult: options.permissionsRemoveResult ?? true,
  }

  const api: ChromeApi = {
    storage: {
      sync: {
        get(_keys: null, callback: (items: Record<string, any>) => void) {
          if (fake.storageDelay) {
            setTimeout(() => callback(fake.stored), fake.storageDelay)
            return
          }
          callback(fake.stored)
        },
        set(items: Record<string, any>, callback: () => void) {
          fake.calls.storageSet.push(items)
          Object.assign(fake.stored, items)
          callback()
        },
      },
      onChanged: {
        addListener(listener) {
          fake.listeners.storageChanged.push(listener)
        },
      },
    },
    scripting: {
      async executeScript(injection: ChromeScriptInjection) {
        fake.calls.executeScript.push(injection)
        if (fake.scriptError) throw fake.scriptError
        if (fake.scriptErrorFor && injection.files?.includes(fake.scriptErrorFor)) {
          throw new Error('Cannot load file ' + fake.scriptErrorFor)
        }
        return [{result: fake.scriptResult}]
      },
      async insertCSS(injection) {
        fake.calls.insertCSS.push(injection)
      },
    },
    tabs: {
      onUpdated: {
        addListener(fn) {
          fake.listeners.tabs.push(fn)
        },
      },
      sendMessage(tabId, message, callback) {
        fake.calls.sendMessage.push({tabId, message})
        if (fake.hasReceiver) {
          api.runtime.lastError = undefined
        } else {
          // No receiver: Chrome errors here (lastError is only set during the callback).
          api.runtime.lastError = {
            message: 'Could not establish connection. Receiving end does not exist.',
          }
        }
        callback?.(fake.sendMessageResponse)
        // Chrome's `lastError` **only has a value during the callback** and is cleared once it
        // returns. Leaving it set would make the next callback read the previous error, and the
        // test output would sprout warnings unrelated to the current case.
        api.runtime.lastError = undefined
      },
      query(_query, callback) {
        callback(fake.activeTabs)
      },
      reload(tabId: number) {
        fake.calls.reload.push(tabId)
      },
    },
    permissions: {
      getAll(callback) {
        callback({permissions: fake.grantedPermissions, origins: fake.grantedOrigins})
        // lastError only has a value during the callback (see the note in sendMessage).
        api.runtime.lastError = undefined
      },
      remove(permissions, callback) {
        fake.calls.permissionsRemoved.push(permissions.origins)
        if (fake.permissionsRemoveResult === false) {
          // Cannot be revoked: the permission stays where it is (the upstream #287 scenario).
          callback(false)
          api.runtime.lastError = undefined
          return
        }
        fake.grantedOrigins = fake.grantedOrigins.filter(
          (origin) => permissions.origins.indexOf(origin) === -1,
        )
        callback(true)
        api.runtime.lastError = undefined
      },
    },
    runtime: {
      onMessage: {
        addListener(fn) {
          fake.listeners.messages.push(fn)
        },
      },
      getURL: options.getURL ?? ((path: string) => 'moz-extension://test' + path),
      openOptionsPage() {},
      lastError: undefined,
    },
    action: {
      setIcon(details, callback) {
        fake.calls.setIcon.push(details)
        callback?.()
      },
    },
  }

  fake.api = api
  return fake
}

/** Install the fake chrome on the global and return a restore function. */
export function installFakeChrome(fake: FakeChrome): () => void {
  const scope = globalThis as {chrome?: unknown}
  const previous = scope.chrome
  scope.chrome = fake.api
  return () => {
    if (previous === undefined) delete scope.chrome
    else scope.chrome = previous
  }
}
