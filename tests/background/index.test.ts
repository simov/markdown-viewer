import {afterAll, beforeAll, expect, test} from 'bun:test'
import {createFakeChrome, installFakeChrome} from './fake-chrome'
import type {FakeChrome} from './fake-chrome'

/**
 * The behaviour of the background entry point.
 *
 * This module registers its listeners **when it is imported** (a top-level side effect), so the
 * whole test file shares a single import.
 */
let fake: FakeChrome
let restore: () => void
let stopServer: () => void
/** The local server origin — the origin table is configured against it, so no network in tests. */
let origin: string

beforeAll(async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response('# hello', {headers: {'content-type': 'text/markdown'}}),
  })
  stopServer = server.stop.bind(server)
  origin = `http://127.0.0.1:${server.port}`

  fake = createFakeChrome({
    stored: {
      origins: {[origin]: {header: true, path: true, match: '\\.md$'}},
      content: {syntax: true, mermaid: false, mathjax: false},
      compiler: 'markdown-it',
      settings: {icon: 'default', theme: 'light'},
    },
    scriptResult: 'text/markdown',
    // Slow storage: simulates the race where the service worker was just started and storage
    // has not been filled in yet.
    storageDelay: 60,
  })
  restore = installFakeChrome(fake)

  await import('../../src/background/index')
})

afterAll(() => {
  restore()
  stopServer()
})

/** Wait until the condition holds (2 seconds at most). */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * The number of injections.
 *
 * There is one `executeScript` per file (see `src/background/inject.ts`), so the call count
 * cannot be used. Every injection round ends with `/content/main.js`, so counting its
 * occurrences counts the rounds. Probe calls (`func`, no `files`) naturally do not count.
 */
function injections(): number {
  return fake.calls.executeScript.filter((call) => call.files?.includes('/content/main.js')).length
}

/** The content script started — the boot message it sends. */
function contentScriptBoots(tabId: number, path = '/a.md'): void {
  fake.listeners.messages[0](
    {message: 'boot'},
    {tab: {id: tabId, url: origin + path}},
    () => {},
  )
}

test('the listeners are registered synchronously on import', () => {
  // An MV3 service worker is only woken up when listeners are registered — "await storage
  // first, then register" leaves the detector absent on a cold start (upstream #288).
  expect(fake.listeners.tabs.length).toBe(1)
  expect(fake.listeners.messages.length).toBe(1)
})

test('the onMessage listener returns true, keeping the message channel open', () => {
  // Returning a Promise does not count as an async response before Chrome 122 — the channel
  // closes outright and sendResponse is never called (the boot message then never arrives).
  const returned = fake.listeners.messages[0]({message: 'x'}, {}, () => {})
  expect(returned).toBe(true)
})

test('tab events are not handled before storage is ready', async () => {
  fake.calls.executeScript.length = 0

  fake.listeners.tabs[0](1, {status: 'loading'}, {url: origin + '/a.md'})

  // Storage is not filled in yet: state.origins is undefined — nothing may be injected here,
  // and above all nothing may throw (the old implementation threw right here).
  expect(fake.calls.executeScript.length).toBe(0)

  // It is handled once storage has been filled in.
  await waitFor(() => fake.calls.executeScript.length > 0)
  expect(fake.calls.executeScript.length).toBeGreaterThan(0)
})

test('the toolbar icon is only set once storage is ready', async () => {
  await waitFor(() => fake.calls.setIcon.length > 0)
  expect(fake.calls.setIcon[0].path['16']).toBe('/icons/default/16x16.png')
})

test('when the content script never came up: one injection on loading, one more on complete', async () => {
  // No receiver → the ping fails → the "wait for the boot message" path is taken.
  fake.hasReceiver = false
  fake.calls.executeScript.length = 0
  const tabId = 101

  fake.listeners.tabs[0](tabId, {status: 'loading'}, {url: origin + '/late.md'})

  // Wait past the liveness probe's limit (500ms) plus a margin.
  await new Promise((resolve) => setTimeout(resolve, 700))

  // One injection on loading is enough: on Firefox that one does not reach the new document
  // anyway, and re-injecting in place just repeats the same failure.
  expect(injections()).toBe(1)

  // The page finished loading: the ping still gets no answer → one more injection (the pass
  // that really takes effect on Firefox). Wait past ping plus the "wait for boot message" limit
  // (500ms) — the probe is that slow by design.
  fake.listeners.tabs[0](tabId, {status: 'complete'}, {url: origin + '/late.md'})
  await new Promise((resolve) => setTimeout(resolve, 800))

  expect(injections()).toBe(2)
  fake.hasReceiver = true
})

test('no re-injection once the content script has started', async () => {
  fake.hasReceiver = false
  fake.calls.executeScript.length = 0
  const tabId = 102

  fake.listeners.tabs[0](tabId, {status: 'loading'}, {url: origin + '/ok.md'})

  // The content script starts 100ms later (it sends the boot message).
  setTimeout(() => contentScriptBoots(tabId, '/ok.md'), 100)

  await new Promise((resolve) => setTimeout(resolve, 700))

  // Only one injection — once the boot message arrives, do not inject again.
  expect(injections()).toBe(1)
  fake.hasReceiver = true
})

test('a page navigation resets the "already started" flag', async () => {
  fake.hasReceiver = false
  fake.calls.executeScript.length = 0
  const tabId = 103

  // First let the content script start once on this tab.
  contentScriptBoots(tabId, '/again.md')
  await new Promise((resolve) => setTimeout(resolve, 50))

  // Then navigate again (loading) — the previous document's content script is gone, so the flag
  // has to be reset.
  fake.listeners.tabs[0](tabId, {status: 'loading'}, {url: origin + '/again.md'})
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(injections()).toBe(1)

  // The flag is reset → on complete the probe waits for boot again → it never comes → one more
  // injection.
  fake.listeners.tabs[0](tabId, {status: 'complete'}, {url: origin + '/again.md'})
  await new Promise((resolve) => setTimeout(resolve, 800))

  expect(injections()).toBe(2)
  fake.hasReceiver = true
})

test('no injection at all when the content script answers the ping', async () => {
  // Before injecting, ping "is there already a content script in this document". An answer
  // means no injection — otherwise the **several** events `tabs.onUpdated` fires for one
  // navigation would inject the whole list repeatedly (the second `prism.min.js` resets Prism
  // and wipes the languages injected on demand).
  fake.hasReceiver = true
  fake.sendMessageResponse = {ok: true}
  fake.calls.executeScript.length = 0
  const tabId = 104

  fake.listeners.tabs[0](tabId, {status: 'loading'}, {url: origin + '/alive.md'})

  await new Promise((resolve) => setTimeout(resolve, 700))

  expect(injections()).toBe(0)
})
