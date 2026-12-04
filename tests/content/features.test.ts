import {afterEach, expect, test} from 'bun:test'
import {ensureNamespace} from '../../src/content/namespace'
import type {MdvContext, MdvState} from '../../src/content/namespace'
import {collectLanguages, highlightAll, init as prismInit, prismThemeCss} from '../../src/content/features/prism'
import type {PrismApi} from '../../src/content/features/prism'
import {cacheBustedUrl} from '../../src/content/features/autoreload'
import {rewriteMermaidCodeBlocks} from '../../src/content/features/mermaid'
import '../../src/content/features/mathjax'
import '../../src/content/features/scroll'

/* ------------------------------------------------------------------ *
 * Global stubs
 *
 * There is no DOM environment in this project (no jsdom), so the **minimal** stubs are
 * written by hand: only the getElementById / createElement / head.appendChild the prism
 * feature uses, plus chrome.runtime.sendMessage / getURL.
 * ------------------------------------------------------------------ */

const scope = globalThis as unknown as {
  chrome?: unknown
  Prism?: unknown
  document?: unknown
  matchMedia?: unknown
}

const saved = {
  chrome: scope.chrome,
  Prism: scope.Prism,
  document: scope.document,
  matchMedia: scope.matchMedia,
}

afterEach(() => {
  scope.chrome = saved.chrome
  scope.Prism = saved.Prism
  scope.document = saved.document
  scope.matchMedia = saved.matchMedia
})

/** Install a minimal DOM stub and return the record of "removed links". */
function stubDocument(): {removed: string[]} {
  const removed: string[] = []
  const elements: Array<{id: string; remove(): void}> = []
  scope.document = {
    getElementById: (id: string) => elements.find((element) => element.id === id) ?? null,
    createElement: () => {
      const element = {
        id: '',
        rel: '',
        type: '',
        href: '',
        remove: () => {
          removed.push(element.id)
        },
      }
      elements.push(element)
      return element
    },
    head: {appendChild: () => {}},
  }
  return {removed}
}

/** Install a chrome stub: record the messages sent, reply asynchronously. */
function stubChrome(reply: unknown, order?: string[]): unknown[] {
  const messages: unknown[] = []
  scope.chrome = {
    runtime: {
      getURL: (path: string) => 'chrome-extension://test' + path,
      sendMessage: (message: unknown, callback?: (response: unknown) => void) => {
        messages.push(message)
        order?.push('sendMessage')
        setTimeout(() => {
          order?.push('reply')
          callback?.(reply)
        }, 0)
      },
    },
  }
  return messages
}

const state = (overrides: Partial<MdvState> = {}): MdvState =>
  ({
    theme: 'github',
    raw: false,
    themes: {width: 'auto'},
    content: {autoreload: false, emoji: false, mathjax: false, mermaid: false, syntax: true, toc: false},
    compiler: 'markdown-it',
    custom: {theme: '', color: 'auto'},
    icon: 'default',
    markdown: '',
    html: '',
    toc: '',
    ...overrides,
  }) as MdvState

const context = (current: MdvState): MdvContext => ({
  state: current,
  mdv: ensureNamespace(),
  update: false,
})

test('every feature registers itself on mdv.features', () => {
  const features = ensureNamespace().features
  for (const name of ['prism', 'mermaid', 'mathjax', 'scroll', 'autoreload']) {
    expect(typeof features[name]?.init).toBe('function')
  }
})

/* ------------------------------------------------------------------ *
 * mermaid class rewriting (R8)
 * ------------------------------------------------------------------ */

test('language-mermaid is rewritten to mermaid', () => {
  expect(rewriteMermaidCodeBlocks('<code class="language-mermaid">graph TD;</code>')).toBe(
    '<code class="mermaid">graph TD;</code>'
  )
})

test('language-mmd is rewritten to mermaid as well', () => {
  expect(rewriteMermaidCodeBlocks('<code class="language-mmd">x</code>')).toBe(
    '<code class="mermaid">x</code>'
  )
})

test('only the class attribute is changed, the HTML structure is untouched', () => {
  const html = '<pre><code class="language-mermaid">graph TD;\nA-->B</code></pre>'
  expect(rewriteMermaidCodeBlocks(html)).toBe(
    '<pre><code class="mermaid">graph TD;\nA-->B</code></pre>'
  )
})

test('an ordinary code block is unaffected', () => {
  const html = '<pre><code class="language-js">const a = 1</code></pre>'
  expect(rewriteMermaidCodeBlocks(html)).toBe(html)
})

/* ------------------------------------------------------------------ *
 * Prism (the mechanism that replaced R3 / R10)
 * ------------------------------------------------------------------ */

test('the syntax colour CSS is chosen by the expanded light/dark mode', () => {
  expect(prismThemeCss('dark')).toBe('/vendor/prism-okaidia.min.css')
  expect(prismThemeCss('light')).toBe('/vendor/prism.min.css')
})

test('highlightAll does not touch the autoloader (non-core languages are injected by the background)', () => {
  // This used to assign to `Prism.plugins.autoloader.languages_path`, but the autoloader was
  // **never injected** (`Prism.plugins.autoloader` is undefined) — a no-op with no receiver.
  // The autoloader is not even bundled any more.
  let touched = false
  const prism = {
    get plugins(): never {
      touched = true
      throw new Error('plugins.autoloader must not be touched')
    },
    highlightAll(): void {},
  } as unknown as PrismApi

  highlightAll(prism)
  expect(touched).toBe(false)
})

test('collectLanguages scans the languages used in the document and deduplicates them', () => {
  const html =
    '<pre><code class="language-js">a</code></pre>' +
    '<pre><code class="language-python">b</code></pre>' +
    '<pre><code class="language-js">c</code></pre>'
  expect(collectLanguages(html)).toEqual(['js', 'python'])
})

test('collectLanguages only accepts the language- token inside a class', () => {
  const html =
    '<pre><code class="language-js">a</code></pre>' +
    '<pre><code class="my-language-x">b</code></pre>' +
    '<span data-language-foo></span>'
  expect(collectLanguages(html)).toEqual(['js'])
})

test('collectLanguages handles several classes and upper case', () => {
  const html = '<code class="foo language-CPP bar">x</code>'
  expect(collectLanguages(html)).toEqual(['cpp'])
})

test('a non-core language: ask the background, highlight only after the reply', async () => {
  const order: string[] = []
  const messages = stubChrome({ok: true}, order)
  stubDocument()
  scope.Prism = {
    highlightAll: () => order.push('highlightAll'),
  } as unknown as PrismApi

  const current = state({
    html: '<pre><code class="language-js">a</code></pre><pre><code class="language-python">b</code></pre>',
  })
  await prismInit(context(current))

  // The message shape matches the background implementation
  expect(messages).toEqual([{message: 'prism', languages: ['js', 'python']}])
  // Order: send the message -> the background replies -> only then highlight
  expect(order).toEqual(['sendMessage', 'reply', 'highlightAll'])
})

test('highlighting continues even when the background injection fails (and logs it)', async () => {
  const messages = stubChrome({ok: false, error: 'boom'})
  stubDocument()
  const order: string[] = []
  scope.Prism = {
    highlightAll: () => order.push('highlightAll'),
  } as unknown as PrismApi

  const errors: unknown[][] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args)
  }
  try {
    await prismInit(context(state({html: '<code class="language-python">x</code>'})))
  } finally {
    console.error = originalError
  }

  expect(messages).toEqual([{message: 'prism', languages: ['python']}])
  expect(order).toEqual(['highlightAll'])
  expect(errors.length).toBeGreaterThan(0)
})

test('turning syntax highlighting off removes the injected colour CSS', async () => {
  const {removed} = stubDocument()
  const messages = stubChrome({ok: true})
  scope.Prism = {
    highlightAll: () => {},
  } as unknown as PrismApi

  // Run once with syntax on -> the colour CSS is injected
  await prismInit(context(state({html: '<code class="language-js">x</code>'})))
  // Then turn it off -> the colour CSS has to be withdrawn
  await prismInit(context(state({content: {syntax: false}})))

  expect(removed).toContain('mdv-prism-style')
  // Once it is off, no languages should be requested any more
  expect(messages).toEqual([{message: 'prism', languages: ['js']}])
})

/* ------------------------------------------------------------------ *
 * The autoreload cache-busting URL
 * ------------------------------------------------------------------ */

test('the cache buster is appended with ?', () => {
  expect(cacheBustedUrl('https://host/page.md', 123)).toBe(
    'https://host/page.md?preventCache=123'
  )
})

test('when the page already has a query string it is appended with & (not ?)', () => {
  expect(cacheBustedUrl('https://host/page.md?a=1', 123)).toBe(
    'https://host/page.md?a=1&preventCache=123'
  )
})

test('the cache buster goes before the #', () => {
  expect(cacheBustedUrl('https://host/page.md?a=1#sec', 123)).toBe(
    'https://host/page.md?a=1&preventCache=123#sec'
  )
})
