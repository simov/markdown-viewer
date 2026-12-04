import {afterEach, beforeEach, expect, test} from 'bun:test'
import {createDetect, ping} from '../../src/background/detect'
import {createFakeChrome, installFakeChrome} from './fake-chrome'
import type {FakeChrome} from './fake-chrome'

let fake: FakeChrome
const restores: (() => void)[] = []

beforeEach(() => {
  fake = createFakeChrome({scriptResult: 'text/markdown'})
  // There is **no** content script in a new document yet — the ping before injecting must fail,
  // otherwise "ask first" would block every normal injection.
  fake.hasReceiver = false
  restores.push(installFakeChrome(fake))
})

afterEach(() => {
  while (restores.length) restores.pop()?.()
})

/** A default set of settings: a `file://` origin decided by path plus content-type. */
function state(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    origins: {
      'file://': {header: true, path: true, match: '\\.(?:md|markdown)$'},
    },
    ...overrides,
  }
}

/** A fake inject that records how many times it was called. */
function fakeInject() {
  const calls: number[] = []
  return {calls, inject: async (tabId: number) => { calls.push(tabId) }}
}

test('anything that is neither loading nor complete is ignored', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {}, {url: 'file:///a.md'})

  expect(calls).toEqual([])
})

test('no injection when a content script is already in the same document (duplicate loading events)', async () => {
  // `tabs.onUpdated` fires several events for **one navigation**. By the time the second
  // `loading` arrives the previous injection round is long finished and the dedup table is
  // cleared — without pinging first the whole list would be injected a second time, and the
  // second `prism.min.js` resets Prism and wipes the languages injected on demand.
  fake.hasReceiver = true
  fake.sendMessageResponse = {ok: true}

  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([])
})

test('on complete, with the content script already there -> do nothing', async () => {
  // Chrome's main path: the injection at `loading` already reached the new document, so
  // complete only confirms — re-injecting would mount twice and wipe the diagrams already
  // rendered.
  fake.hasReceiver = true
  fake.sendMessageResponse = {ok: true}

  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'complete'}, {url: 'file:///a.md'})

  expect(calls).toEqual([])
})

test('on complete, without a content script -> inject once more (Firefox main path)', async () => {
  // Firefox has no injectImmediately: the executeScript at loading lands on the **previous**
  // document, the script is dropped with the navigation, and executeScript still resolves — so
  // the user sees "the log says injected, the page is still plain text". The complete pass is
  // the only injection that really takes effect.
  const {calls, inject} = fakeInject()
  let probes = 0
  const detect = createDetect({
    state: state(),
    inject,
    probe: async () => {
      probes++
      return calls.length > 0
    },
  })

  await detect.tab(1, {status: 'complete'}, {url: 'file:///a.md'})

  expect(calls).toEqual([1])
  // A ping was made before injecting (no receiver in the fake chrome -> false), and one more
  // confirmation afterwards; once that passes nothing else happens.
  expect(probes).toBe(1)
})

test('still not up after the complete pass -> say where to look next', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => false})

  const warnings: string[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '))
  }
  try {
    await detect.tab(1, {status: 'complete'}, {url: 'file:///a.md'})
  } finally {
    console.warn = warn
  }

  expect(calls).toEqual([1])
  // Not just "no answer" — it has to point at the "boot failed" line in the page console.
  expect(warnings.join('\n')).toContain('boot failed')
})

test('no URL is ignored', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {})

  expect(calls).toEqual([])
})

test('no matching origin is ignored', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'https://example.com/a.md'})

  expect(calls).toEqual([])
})

test('a non-matching path is not injected', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.txt'})

  expect(calls).toEqual([])
})

test('a non-matching content-type is not injected', async () => {
  fake.scriptResult = 'text/html'
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([])
})

test('a matching content-type is injected', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(3, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([3])
})

test('a failed content-type probe does not break the chain, and does not inject', async () => {
  fake.scriptError = new Error('Cannot access contents of the page')
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  // The failed probe warns once — keep the test output clean.
  const warn = console.warn
  console.warn = () => {}
  try {
    // Not throwing is the point.
    await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})
  } finally {
    console.warn = warn
  }

  expect(calls).toEqual([])
})

test('a path-only origin does not probe the content-type', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({
    state: state({
      origins: {'file://': {header: false, path: true, match: '\\.md$'}},
    }),
    inject,
    probe: async () => true,
  })

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([1])
  // executeScript was not called at all (the injection itself does not count — that is inject's
  // job).
  expect(fake.calls.executeScript).toEqual([])
})

test('on loading, a probe that never comes up means **no** in-place re-injection: complete handles it', async () => {
  // Re-injecting here just repeats the same failure (an injection at that moment does not reach
  // the new document on Firefox anyway) and makes it look like "it was retried and still does
  // not work". The real remedy is the complete pass.
  const {calls, inject} = fakeInject()
  let probes = 0
  const detect = createDetect({
    state: state(),
    inject,
    probe: async () => {
      probes++
      return false
    },
  })

  const logs: string[] = []
  const log = console.log
  console.log = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '))
  }
  try {
    await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})
  } finally {
    console.log = log
  }

  expect(calls).toEqual([1])
  expect(probes).toBe(1)
  expect(logs.join('\n')).toContain('retrying once the page has loaded')
})

test('a liveness probe that says it is up means no re-injection', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([1])
})

test('there is no one-shot wakeup reload', async () => {
  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  // The signature move of the old implementation was chrome.tabs.reload(id) — reload the page
  // and try again.
  expect(fake.calls.reload).toEqual([])
  // A ping is made before injecting ("is there already a content script in this document"), but
  // **only one**: more would be repeated probing rather than "reload and try again".
  expect(fake.calls.sendMessage.length).toBe(1)
  expect(calls).toEqual([1])
})

test('ping only counts as alive when the content script answers explicitly', async () => {
  // The content script replied {ok: true} → it is there.
  fake.hasReceiver = true
  fake.sendMessageResponse = {ok: true}
  expect(await ping(1)).toBe(true)

  // There is a receiver, but it **does not answer** — in real Chrome lastError is then
  // "The message port closed before a response was received".
  // That **does not count as alive**: this used to check "is there a lastError", and since the
  // content script never replied, ping **always returned false**, making "no content script"
  // and "a content script that is alive but silent" indistinguishable.
  fake.sendMessageResponse = undefined
  expect(await ping(1)).toBe(false)

  // No receiver at all → not alive.
  fake.hasReceiver = false
  fake.sendMessageResponse = {ok: true}
  expect(await ping(1)).toBe(false)
})

test('ping sends {message: "ping"}', async () => {
  await ping(7)

  expect(fake.calls.sendMessage).toEqual([{tabId: 7, message: {message: 'ping'}}])
})

test('a missing local file access permission: say it plainly, and do not inject', async () => {
  // Firefox 153+: `file://` access is a **separate permission that is off by default**. Without
  // it the extension cannot touch local files at all — so it has to be established **before**
  // injecting, instead of letting a later "content-type probe failed" take the blame.
  fake.api.extension = {
    isAllowedFileSchemeAccess: async () => false,
  } as any

  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  const warnings: string[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '))
  }
  try {
    await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})
  } finally {
    console.warn = warn
  }

  // Nothing was injected.
  expect(calls).toEqual([])
  // And the hint is **actionable**, not "probe failed".
  expect(warnings.join('\n')).toContain('local file access permission')
  expect(warnings.join('\n')).toContain('about:addons')
})

test('when the browser cannot tell about file permissions (Chrome / old Firefox): render anyway', async () => {
  // Cannot tell is not the same as not granted. Rendering must not be refused just because the
  // answer is unavailable.
  delete (fake.api as any).extension

  const {calls, inject} = fakeInject()
  const detect = createDetect({state: state(), inject, probe: async () => true})

  await detect.tab(1, {status: 'loading'}, {url: 'file:///a.md'})

  expect(calls).toEqual([1])
})

test('a local file that matches no origin says plainly that the match is the problem', async () => {
  const {calls, inject} = fakeInject()
  // The origin only accepts .md, and this file is a .txt.
  const detect = createDetect({state: state(), inject, probe: async () => true})

  const logs: string[] = []
  const log = console.log
  console.log = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '))
  }
  try {
    await detect.tab(1, {status: 'loading'}, {url: 'file:///a.txt'})
  } finally {
    console.log = log
  }

  expect(calls).toEqual([])
  expect(logs.join('\n')).toContain('match')
})
