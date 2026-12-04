/**
 * The background step: bundle the background script into **one** ESM bundle.
 *
 * ## One source, two manifests
 *
 * Firefox MV3 does **not** support `background.service_worker` (MDN BCD:
 * `firefox: false`), and Chrome MV3 does **not** accept `background.scripts` ("MV2 only").
 * Both support `background.type: "module"`.
 *
 * So: one source, bundled into a **single** `background/index.js`,
 * - Chrome: `{"service_worker": "/background/index.js", "type": "module"}`
 * - Firefox: `{"scripts": ["/background/index.js"], "type": "module"}`
 *
 * Firefox's `background.scripts` only lists the entry file; the other modules are pulled in
 * through ESM imports.
 *
 * ## The format must be ESM
 *
 * Not IIFE: Firefox's background page loads this file with `type: "module"`, so static
 * `import`s have to resolve. The artifact must also **not** contain `importScripts(` —
 * that API does not exist in a Firefox background page at all (the old implementation used
 * it to load modules, so the Firefox background threw on startup and the detector was never
 * registered).
 *
 * ## Artifact liveness assertion
 *
 * "The file exists" cannot catch a dead bundle — such an artifact loads, reports nothing,
 * and does nothing. This **actually evaluates** the artifact in a minimal sandbox and
 * asserts that it really registered its listeners (registering them synchronously is what
 * lets the service worker be woken up, see `src/background/index.ts`).
 */
import {mkdir, readFile} from 'node:fs/promises'
import {dirname, resolve} from 'node:path'
import {assertExists, assertNotContains} from '../lib/assert'
import {assertBundleAlive, bunBuild} from '../lib/bundle'
import {paths} from '../lib/paths'

/**
 * The minimal globals the background artifact needs when evaluated in a sandbox.
 *
 * `chrome` is a fake API that **keeps score**: it records how many listeners were
 * registered on `chrome.__listeners`, which is what the liveness assertion reads to decide
 * "did the artifact actually do any work".
 *
 * The storage callbacks fire **synchronously** — no async logic runs during evaluation, so
 * the assertion has a result immediately.
 */
export function backgroundStubs(): Record<string, unknown> {
  const listeners = {tabs: 0, messages: 0}
  return {
    console: {log() {}, warn() {}, error() {}},
    chrome: {
      __listeners: listeners,
      storage: {
        sync: {
          get(_keys: unknown, callback: (items: Record<string, unknown>) => void) {
            callback({})
          },
          set(_items: Record<string, unknown>, callback: () => void) {
            callback()
          },
        },
        onChanged: {addListener() {}},
      },
      scripting: {
        executeScript: async () => [],
        insertCSS: async () => {},
      },
      tabs: {
        onUpdated: {
          addListener() {
            listeners.tabs++
          },
        },
        sendMessage(_id: number, _message: unknown, callback?: (response: unknown) => void) {
          callback?.(undefined)
        },
        query(_query: unknown, callback: (tabs: unknown[]) => void) {
          callback([])
        },
      },
      runtime: {
        onMessage: {
          addListener() {
            listeners.messages++
          },
        },
        getURL: (path: string) => 'moz-extension://test' + path,
        openOptionsPage() {},
        lastError: undefined,
      },
      // The permission cleanup (spec §6.8 / #287) runs on the init path, so these two APIs
      // **must** be present in the sandbox — otherwise evaluation throws a TypeError, the
      // catch swallows it and the assertion still passes, hiding a broken
      // `cleanPermissions`.
      permissions: {
        getAll(callback: (result: {permissions: unknown[]; origins: string[]}) => void) {
          callback({permissions: [], origins: []})
        },
        remove(_permissions: unknown, callback?: (removed: boolean) => void) {
          callback?.(true)
        },
      },
      action: {
        setIcon(_details: unknown, callback?: () => void) {
          callback?.()
        },
      },
    },
  }
}

export async function buildBackground(browser: 'chrome' | 'firefox'): Promise<void> {
  const source = resolve(paths.src, 'background', 'index.ts')
  assertExists(source, 'background source')

  const outFile = resolve(paths.dist, browser, 'background', 'index.js')
  await mkdir(dirname(outFile), {recursive: true})

  await bunBuild(
    [
      '--format', 'esm',
      '--target', 'browser',
      '--outfile', outFile,
      source,
    ],
    'background',
  )

  assertExists(outFile, 'background output')

  const code = await readFile(outFile, 'utf8')
  // importScripts() does not exist in a Firefox background page — its presence means the
  // wrong format.
  assertNotContains(code, 'importScripts(', 'background output')

  // Liveness assertion: the artifact must really register its listeners (synchronous
  // registration is what lets the service worker be woken up).
  assertBundleAlive(
    [{path: outFile, label: 'background bundle'}],
    {
      probe:
        'chrome && chrome.__listeners ? ' +
        'chrome.__listeners.tabs > 0 && chrome.__listeners.messages > 0 : false',
      expect: 'the tab and message listeners to be registered',
      stubs: backgroundStubs(),
    },
    'background',
  )

  console.log(`[background] ${browser}: background script written to dist/${browser}/background/index.js`)
}
