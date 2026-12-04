import {afterEach, beforeEach, expect, test} from 'bun:test'
import {STYLE_FILES, createInject, injectionFiles} from '../../src/background/inject'
import {createFakeChrome, installFakeChrome} from './fake-chrome'
import type {FakeChrome} from './fake-chrome'

let fake: FakeChrome
const restores: (() => void)[] = []

beforeEach(() => {
  fake = createFakeChrome()
  restores.push(installFakeChrome(fake))
})

afterEach(() => {
  while (restores.length) restores.pop()?.()
})

/** A fully enabled set of settings. */
function fullState(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    compiler: 'markdown-it',
    content: {syntax: true, mermaid: true, mathjax: true, emoji: true, toc: true, autoreload: false},
    ...overrides,
  }
}

test('injection order: compiler -> vendor -> mathjax config -> mathjax library -> main.js', () => {
  const files = injectionFiles(fullState())

  expect(files).toEqual([
    '/vendor/compiler-markdown-it.js',
    '/vendor/mithril.min.js',
    '/vendor/prism.min.js',
    '/vendor/mermaid.min.js',
    '/vendor/panzoom.min.js',
    '/content/mathjax.js',
    '/vendor/mathjax/tex-mml-chtml.js',
    '/content/main.js',
  ])
})

test('main.js is always last', () => {
  for (const compiler of ['markdown-it', 'marked', 'remark']) {
    const files = injectionFiles(fullState({compiler}))
    expect(files.at(-1)).toBe('/content/main.js')
  }
})

test('only the selected compiler is injected', () => {
  expect(injectionFiles(fullState({compiler: 'marked'}))).toContain('/vendor/compiler-marked.js')
  expect(injectionFiles(fullState({compiler: 'marked'}))).not.toContain('/vendor/compiler-markdown-it.js')
  expect(injectionFiles(fullState({compiler: 'remark'}))).toContain('/vendor/compiler-remark.js')
})

test('the mathjax configuration comes before the library', () => {
  const files = injectionFiles(fullState())
  // MathJax 4 reads MathJax.config only once, when the library loads — a configuration that
  // arrives later has no effect.
  expect(files.indexOf('/content/mathjax.js')).toBeLessThan(
    files.indexOf('/vendor/mathjax/tex-mml-chtml.js'),
  )
})

test('prism-autoloader is not injected', () => {
  // The <script> the autoloader creates executes in the page's main world, so the language
  // never reaches our Prism in the isolated world. Non-core languages are injected on demand
  // by the background instead (the prism branch in messages.ts).
  for (const compiler of ['markdown-it', 'marked', 'remark']) {
    expect(injectionFiles(fullState({compiler})).join(' ')).not.toContain('autoloader')
  }
})

test('a disabled feature does not inject its file', () => {
  const files = injectionFiles(
    fullState({content: {syntax: false, mermaid: false, mathjax: false}}),
  )
  expect(files).toEqual(['/vendor/compiler-markdown-it.js', '/vendor/mithril.min.js', '/content/main.js'])
})

test('injection calls executeScript **once per file**, in the order of the list', async () => {
  // Why the whole array cannot be handed over at once: when one file throws, Firefox drops
  // **every remaining file in that array** while `executeScript` still resolves. The reported
  // "turning mathjax on turns the page into plain text" was `/content/main.js`, which comes
  // after `tex-mml-chtml.js`, never being executed.
  const inject = createInject(() => fullState())

  await inject(7)

  const files = injectionFiles(fullState())
  expect(fake.calls.executeScript.length).toBe(files.length)
  // Every call carries one file, in list order.
  expect(fake.calls.executeScript.map((call) => call.files)).toEqual(
    files.map((file) => [file]),
  )
  for (const call of fake.calls.executeScript) {
    expect(call.target).toEqual({tabId: 7})
  }
  // `main.js` is still the last one injected.
  expect(fake.calls.executeScript.at(-1)?.files).toEqual(['/content/main.js'])
})

test('one document gets one injection round: two concurrent calls share the same promise', async () => {
  // One pass on `loading` plus one safety pass on `complete` may overlap. Injecting the whole
  // list twice means: the second `prism.min.js` resets Prism to the core bundle (wiping the
  // python injected on demand), and the second `content/mathjax.js` hits "MathJax is already
  // loaded, so this configuration has no effect".
  const inject = createInject(() => fullState())

  await Promise.all([inject(7), inject(7)])

  const files = injectionFiles(fullState())
  expect(fake.calls.executeScript.length).toBe(files.length)
})

test('after reset a new injection is allowed (a new navigation is another document)', async () => {
  // The deduplication only covers the **concurrent** round; "do not inject the same document
  // twice" is guaranteed by detect's liveness probe (ping first on `complete`, and do not
  // inject when it answers). This only verifies that reset opens the door again.
  const inject = createInject(() => fullState())
  const files = injectionFiles(fullState())

  await inject(7)
  expect(fake.calls.executeScript.length).toBe(files.length)

  // A new navigation must inject again, otherwise the new document never gets a content
  // script.
  inject.reset(7)
  await inject(7)
  expect(fake.calls.executeScript.length).toBe(files.length * 2)
})

test('one failing file does not affect the ones after it (main.js still runs)', async () => {
  const inject = createInject(() => fullState())
  // Make the mathjax file throw on injection — on Firefox it really does.
  fake.scriptErrorFor = '/vendor/mathjax/tex-mml-chtml.js'

  const errors: string[] = []
  const error = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args.map((a) => String(a)).join(' '))
  }
  try {
    await inject(7)
  } finally {
    console.error = error
  }

  // Not one of the later files is missing.
  const files = injectionFiles(fullState())
  expect(fake.calls.executeScript.map((call) => call.files?.[0])).toEqual(files)
  expect(fake.calls.executeScript.at(-1)?.files).toEqual(['/content/main.js'])
  // And the failing file is named.
  expect(errors.join('\n')).toContain('/vendor/mathjax/tex-mml-chtml.js')
})

test('injection no longer writes an args global into the page', async () => {
  const inject = createInject(() => fullState())

  await inject(7)

  // The old injection block used executeScript({func}) to write an args global and also poked
  // at document.querySelector('pre').style before injecting — crashing outright on a page
  // without a <pre>.
  for (const call of fake.calls.executeScript) {
    expect(call.func).toBeUndefined()
    expect('args' in call).toBe(false)
  }
})

test('styles are injected with insertCSS in one call', async () => {
  const inject = createInject(() => fullState())

  await inject(7)

  expect(fake.calls.insertCSS.length).toBe(1)
  expect(fake.calls.insertCSS[0].files).toEqual(['/content/index.css', '/content/themes.css'])
  expect(STYLE_FILES).toEqual(['/content/index.css', '/content/themes.css'])
})
