import {expect, test} from 'bun:test'
import {buildHtml, handleMessage} from '../../src/content/main'
import {ensureNamespace} from '../../src/content/namespace'
import type {MdvState} from '../../src/content/namespace'
import '../../src/content/compilers/markdown-it'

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

test('buildHtml compiles and adds anchors', () => {
  const html = buildHtml(state({markdown: '# Title'}))
  expect(html).toContain('<h1 id="title">')
  expect(html).toContain('class="anchor"')
})

test('buildHtml computes the ToC when it is enabled', () => {
  const current = state({
    markdown: '# Title',
    content: {autoreload: false, emoji: false, mathjax: false, mermaid: false, syntax: true, toc: true},
  })
  buildHtml(current)
  expect(current.toc).toContain('href="#title"')
})

test('buildHtml rewrites the class of a mermaid code block', () => {
  const html = buildHtml(
    state({
      markdown: '```mermaid\ngraph TD;\n```',
      content: {autoreload: false, emoji: false, mathjax: false, mermaid: true, syntax: true, toc: false},
    })
  )
  expect(html).toContain('<code class="mermaid">')
  expect(html).not.toContain('language-mermaid')
})

test('buildHtml throws when there is no compiler', () => {
  expect(() => buildHtml(state({compiler: 'nope'}))).toThrow(/no compiler available/)
})

test('buildHtml encodes the spaces in a URL', () => {
  // Upstream #242: with a space in the path, the browser requests the literal space path.
  // The compiler encodes markdown link targets itself (`[x](<a b.png>)` → `a%20b.png`), but
  // **raw HTML** is passed straight through — that is where encodeUrls has to step in.
  const html = buildHtml(state({markdown: '<img src="my image.png">', 'markdown-it': {html: true}}))
  expect(html).toContain('my%20image.png')
  expect(html).not.toContain('my image.png')
})

test('buildHtml renders alerts under the github themes', () => {
  const markdown = '> [!NOTE]\n> Useful information.'
  const html = buildHtml(state({markdown, 'markdown-it': {alerts: true}}))
  expect(html).toContain('markdown-alert markdown-alert-note')
  expect(html).toContain('markdown-alert-title')
})

test('buildHtml renders alerts under github-dark as well', () => {
  const markdown = '> [!NOTE]\n> Useful information.'
  const html = buildHtml(state({theme: 'github-dark', markdown, 'markdown-it': {alerts: true}}))
  expect(html).toContain('markdown-alert markdown-alert-note')
})

test('buildHtml does not render alerts under other themes', () => {
  // The other 30+ themes have no `.markdown-alert` styling, so it would render as an
  // unstyled box — worse than plain text.
  const markdown = '> [!NOTE]\n> Useful information.'
  const html = buildHtml(state({theme: 'cleanrmd', markdown, 'markdown-it': {alerts: true}}))
  expect(html).not.toContain('markdown-alert')
  expect(html).toContain('[!NOTE]')
})

test('buildHtml does not render alerts when the alerts switch is off', () => {
  const markdown = '> [!NOTE]\n> Useful information.'
  const html = buildHtml(state({markdown, 'markdown-it': {alerts: false}}))
  expect(html).not.toContain('markdown-alert')
})

test('the content script answers the background ping', () => {
  // The background's liveness probe uses this reply to decide "the content script is here
  // right now". Without an answer lastError is "The message port closed before a response
  // was received" — the background cannot tell "no content script" from "a content script
  // that does not answer".
  let answer: unknown
  const returned = handleMessage({message: 'ping'}, {}, (res) => {
    answer = res
  })

  expect(answer).toEqual({ok: true})
  // Returning true = keep the message channel open (the reply is synchronous, but returning
  // it explicitly is clearer).
  expect(returned).toBe(true)
})

test('the ping reply does not depend on whether the content script finished rendering', () => {
  // It has to answer without a state too — ping is the signal for "is a receiver there",
  // not "did it render".
  const namespace = ensureNamespace()
  const saved = namespace.state
  namespace.state = null
  try {
    let answer: unknown
    handleMessage({message: 'ping'}, {}, (res) => {
      answer = res
    })
    expect(answer).toEqual({ok: true})
  } finally {
    namespace.state = saved
  }
})

test('the theme messages do not answer (they need no reply)', async () => {
  const namespace = ensureNamespace()
  const saved = namespace.state
  namespace.state = state()
  // `theme` triggers a redraw — there is no DOM in a unit test, so the redraw throws. Silence
  // that log. **It has to be awaited through the rejection** (the redraw is asynchronous),
  // otherwise the log leaks into another case.
  const originalError = console.error
  console.error = () => {}
  try {
    let answered = false
    const returned = handleMessage({message: 'theme', theme: 'github-dark'}, {}, () => {
      answered = true
    })
    expect(answered).toBe(false)
    expect(returned).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 10))
  } finally {
    console.error = originalError
    namespace.state = saved
  }
})
