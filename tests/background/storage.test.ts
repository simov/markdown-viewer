import {afterEach, beforeEach, expect, test} from 'bun:test'
import {createStorage, defaultState, fillCompilerDefaults} from '../../src/background/storage'
import {NEW_DEFAULT_MATCH, OLD_DEFAULT_MATCH} from '../../src/shared/storage-migrations'
import {createFakeChrome, installFakeChrome} from './fake-chrome'

const restores: (() => void)[] = []

beforeEach(() => {
  // The background needs the chrome API as soon as it is created (the onChanged listener is
  // registered synchronously).
  install()
})

afterEach(() => {
  while (restores.length) restores.pop()?.()
})

/** Install a fake chrome and return it. */
function install(stored: Record<string, any> = {}, grantedOrigins: string[] = []) {
  const fake = createFakeChrome({stored, grantedOrigins})
  restores.push(installFakeChrome(fake))
  return fake
}

test('defaults.match is the case-insensitive new default', () => {
  const storage = createStorage()

  // A new origin uses defaults.match as its template — it must carry (?i), otherwise a
  // user-created origin falls back to case sensitivity and `.MD` stops working again (upstream
  // #245 was only half fixed).
  expect(storage.defaults.match).toBe(NEW_DEFAULT_MATCH)
  expect(storage.defaults.match).toContain('(?i)')
  expect(storage.defaults.match).not.toBe(OLD_DEFAULT_MATCH)

  // The default file:// origin uses the same template.
  expect(storage.defaults.origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
})

test('filling defaults per key: values the user stored are kept, missing keys are added', () => {
  const state: Record<string, any> = {
    'markdown-it': {breaks: true, footnote: false},
    marked: {breaks: false},
  }

  fillCompilerDefaults(state)

  // A false the user explicitly stored must not be overwritten by the default.
  expect(state['markdown-it'].footnote).toBe(false)
  expect(state['markdown-it'].breaks).toBe(true)
  // The missing keys are added.
  expect(state['markdown-it'].html).toBe(true)
  expect(state['markdown-it'].linkify).toBe(true)
  expect(state.marked.gfm).toBe(true)
  // A wholly missing compiler configuration is created from the defaults.
  expect(state.remark.gfm).toBe(true)
})

test('init() returns a Promise before storage has been filled in', async () => {
  install()

  const storage = createStorage()
  const ready = storage.init()

  // It is already a Promise without awaiting — the caller can register listeners first and
  // await it afterwards.
  expect(ready).toBeInstanceOf(Promise)

  await ready
  expect(storage.state.origins).toBeDefined()
})

test('init() writes the migrated state back', async () => {
  const fake = install({
    origins: {'file://': {header: true, path: true, match: OLD_DEFAULT_MATCH}},
    match: OLD_DEFAULT_MATCH,
  })

  const storage = createStorage()
  await storage.init()

  // The old default match is swapped for the new (case-insensitive) one.
  expect(storage.state.origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
  expect(storage.state.match).toBe(NEW_DEFAULT_MATCH)
  // Written back to storage.
  expect(fake.calls.storageSet.length).toBe(1)
  expect(fake.calls.storageSet[0].origins['file://'].match).toBe(NEW_DEFAULT_MATCH)
})

test('init() leaves a user-written match alone', async () => {
  install({
    origins: {'https://example.com': {header: true, path: true, match: '\\.custom$'}},
    match: '\\.custom$',
  })

  const storage = createStorage()
  await storage.init()

  expect(storage.state.origins['https://example.com'].match).toBe('\\.custom$')
  expect(storage.state.match).toBe('\\.custom$')
})

test('init() fills in the missing compiler defaults without overwriting stored values', async () => {
  install({
    'markdown-it': {breaks: true, footnote: false},
  })

  const storage = createStorage()
  await storage.init()

  expect(storage.state['markdown-it'].footnote).toBe(false)
  expect(storage.state['markdown-it'].html).toBe(true)
  expect(storage.state.marked.gfm).toBe(true)
})

test('a fresh install really gets every content option but autoreload turned on', async () => {
  // The defaults only reach the user through `init()`, so assert on the state it produces and not
  // just on `defaultState()` — a default that never gets wired in is no default at all.
  install()
  const storage = createStorage()
  await storage.init()

  expect(storage.state.content).toEqual({
    autoreload: false,
    emoji: true,
    mathjax: true,
    mermaid: true,
    syntax: true,
    toc: true,
  })
})

test('an existing user keeps the content switches they already have', async () => {
  // A stored `false` cannot be told apart from "never configured", so changing a default must not
  // rewrite what is already in storage — only a fresh install and the Defaults button get the new
  // values.
  install({content: {emoji: false, mathjax: false, mermaid: false, syntax: true, toc: false, autoreload: false}})
  const storage = createStorage()
  await storage.init()

  expect(storage.state.content.emoji).toBe(false)
  expect(storage.state.content.mathjax).toBe(false)
  expect(storage.state.content.toc).toBe(false)
})

test('set() writes storage and updates the in-memory state', async () => {
  const fake = install()

  const storage = createStorage()
  await storage.init()
  await storage.set({theme: 'dark'})

  expect(fake.calls.storageSet.at(-1)).toEqual({theme: 'dark'})
  expect(storage.state.theme).toBe('dark')
})

test('the in-memory state is refreshed when another window changes a setting', async () => {
  const fake = install()

  const storage = createStorage()
  await storage.init()

  expect(fake.listeners.storageChanged.length).toBe(1)
  fake.listeners.storageChanged[0]({theme: {newValue: 'dark'}}, 'sync')

  expect(storage.state.theme).toBe('dark')
})

test('all three compilers are in the defaults', () => {
  const defaults = defaultState()
  expect(defaults['markdown-it']).toBeDefined()
  expect(defaults.marked).toBeDefined()
  expect(defaults.remark).toBeDefined()
  expect(defaults.compiler).toBe('markdown-it')
  expect(defaults.content.syntax).toBe(true)
})

test('every content option except autoreload defaults to on', () => {
  // A rendered document should look complete without hunting through switches first. The
  // additive options only change a page that contains the matching syntax, so having them on
  // costs nothing on a page that does not.
  const {content} = defaultState()
  expect(content).toEqual({
    autoreload: false,
    emoji: true,
    mathjax: true,
    mermaid: true,
    syntax: true,
    toc: true,
  })
  // autoreload polls the source once per second for as long as the tab is open — a continuous
  // cost with no visible benefit on a page nobody is editing, so it stays opt-in.
  expect(content.autoreload).toBe(false)
})

test('a failed write does not make init() reject — one failed write must not kill the background', async () => {
  const fake = install()
  // Hitting chrome.storage.sync's write rate limit (MAX_WRITE_OPERATIONS_PER_MINUTE), or a
  // transient sync failure.
  fake.api.storage.sync.set = (_items, callback) => {
    fake.api.runtime.lastError = {message: 'Exceeded maximum number of writes'}
    callback()
    // Chrome's lastError only has a value during the callback — it is cleared once it returns.
    // Leaving it set would make a later `permissions.getAll` read this write failure's leftover
    // error and add a warning unrelated to the current case to the test output.
    fake.api.runtime.lastError = undefined
  }

  const error = console.error
  console.error = () => {}
  try {
    const storage = createStorage()
    // It must not reject — the in-memory state was already filled in by then.
    await storage.init()
    expect(storage.state.origins).toBeDefined()
    expect(storage.state.compiler).toBe('markdown-it')
  } finally {
    console.error = error
  }
})

test('stale host permissions are cleaned up on initialisation (#287)', async () => {
  // Spec §6.8: the logic of the old md.storage.bug() has to be kept.
  const fake = install(
    {
      origins: {
        'file://': {header: true, path: true, match: 'x'},
        'https://a.com': {header: true, path: true, match: 'y'},
      },
    },
    // Permissions left behind after an extension reload: stale.com is no longer in the origin
    // table.
    ['file:///*', 'https://a.com/*', 'https://stale.com/*'],
  )

  const log = console.log
  console.log = () => {}
  try {
    const storage = createStorage()
    await storage.init()
  } finally {
    console.log = log
  }

  // What is compared is the origin of the entry against the permission pattern — the trailing
  // /* is stripped before comparing.
  expect(fake.calls.permissionsRemoved).toEqual([['https://stale.com/*']])
})

test('deleting an origin removes its host permission', async () => {
  const fake = install(
    {
      origins: {
        'file://': {header: true, path: true, match: 'x'},
        'https://a.com': {header: true, path: true, match: 'y'},
      },
    },
    ['file:///*', 'https://a.com/*'],
  )

  const log = console.log
  console.log = () => {}
  try {
    const storage = createStorage()
    await storage.init()
    fake.calls.permissionsRemoved.length = 0

    await storage.set({origins: {'file://': {header: true, path: true, match: 'x'}}})
  } finally {
    console.log = log
  }

  expect(fake.calls.permissionsRemoved).toEqual([['https://a.com/*']])
})

test('a failed permission read does not affect init()', async () => {
  const fake = install()
  fake.api.permissions.getAll = (callback) => {
    fake.api.runtime.lastError = {message: 'no permission'}
    callback({})
  }

  const warn = console.warn
  console.warn = () => {}
  try {
    const storage = createStorage()
    await storage.init()
    expect(storage.state.origins).toBeDefined()
  } finally {
    console.warn = warn
  }
})

test('a change from another window also goes through filling and migration', async () => {
  const fake = install()
  const storage = createStorage()
  await storage.init()

  // The options page wrote a "partial" compiler configuration — the missing keys get filled in.
  fake.listeners.storageChanged[0]({'markdown-it': {newValue: {breaks: true}}}, 'sync')
  expect(storage.state['markdown-it'].breaks).toBe(true)
  expect(storage.state['markdown-it'].footnote).toBe(true)
  expect(storage.state['markdown-it'].html).toBe(true)

  // The migration has to run again too: the old default match is swapped for the new one.
  fake.listeners.storageChanged[0](
    {origins: {newValue: {'https://x.com': {header: true, path: true, match: OLD_DEFAULT_MATCH}}}},
    'sync',
  )
  expect(storage.state.origins['https://x.com'].match).toBe(NEW_DEFAULT_MATCH)
})
