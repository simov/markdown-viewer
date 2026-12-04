import {expect, test} from 'bun:test'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {createMarkedCompiler} from '../../src/content/compilers/marked'

const defaults = compilerSpecs.marked.defaults

function compile(markdown: string, overrides: Record<string, unknown> = {}): string {
  return createMarkedCompiler({...defaults, ...overrides}).compile(markdown)
}

test('marked headings carry an id', () => {
  // The id comes from marked-gfm-heading-id, the only source of heading ids in marked >= 13
  expect(compile('# Hello')).toContain('<h1 id="hello">')
})

test('marked does not let duplicate headings collide', () => {
  const html = compile('# A\n\n# A')
  expect(html).toContain('<h1 id="a">')
  expect(html).toContain('<h1 id="a-1">')
})

test('marked recomputes ids from scratch on every compile', () => {
  // The marked instance is reused (memo), so the slugger state must not leak into the second
  // compile: the second pass has to start over from a / a-1, not a-1 / a-2.
  const compiler = createMarkedCompiler({...defaults})
  const first = compiler.compile('# A\n\n# A')
  const second = compiler.compile('# A\n\n# A')
  expect(second).toBe(first)
  expect(second).toContain('<h1 id="a">')
  expect(second).toContain('<h1 id="a-1">')
})

test('marked renders tables', () => {
  expect(compile('| a | b |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>')
})

test('marked renders footnotes', () => {
  // marked has no footnote support of its own; marked-footnote provides it
  const html = compile('text[^1]\n\n[^1]: note')
  expect(html).toContain('data-footnote-ref')
  expect(html).toContain('id="footnote-1"')
})

test('marked renders task lists', () => {
  expect(compile('- [x] done')).toContain('type="checkbox"')
})

test("marked's linkify switch takes effect", () => {
  // example.com is used instead of https://x.test: GFM's built-in autolink turns a bare URL
  // that already has a scheme into a link regardless of the linkify plugin, so it could not
  // test the switch.
  expect(compile('see example.com')).toContain('<a href="http://example.com">')
  expect(compile('see example.com', {linkify: false})).not.toContain('<a href=')
})

test("marked's smartypants switch takes effect", () => {
  // smartypants emits HTML entities (&#8220;), which the browser shows as curly quotes
  expect(compile('"q"', {smartypants: true})).toContain('&#8220;')
  expect(compile('"q"', {smartypants: false})).not.toContain('&#8220;')
})

test("marked's gfm switch takes effect", () => {
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  expect(compile(table)).toContain('<table>')
  expect(compile(table, {gfm: false})).not.toContain('<table>')
})

test('marked still has heading ids with gfm turned off', () => {
  // gfmHeadingId is enabled unconditionally: it is the only source of heading ids in
  // marked >= 13
  expect(compile('# Hello', {gfm: false})).toContain('<h1 id="hello">')
})

test('marked options are fixed at creation time', () => {
  // Early binding: createMarkedCompiler() takes a snapshot of the options and compile() only
  // ever uses that snapshot. The caller mutating its own options object afterwards does not
  // affect a compiler that already exists.
  // (markdown-it and remark bind early too — the three compilers must share this contract.)
  const options = {...defaults}
  const compiler = createMarkedCompiler(options)
  expect(compiler.compile('see example.com')).toContain('<a href="http://example.com">')
  options.linkify = false
  expect(compiler.compile('see example.com')).toContain('<a href="http://example.com">')
})

test("marked's breaks switch takes effect", () => {
  expect(compile('a\nb', {breaks: true})).toContain('<br>')
  expect(compile('a\nb', {breaks: false})).not.toContain('<br>')
})

test("marked's pedantic switch takes effect", () => {
  // pedantic does not fix the quirks of raw markdown: `#hello` (no space after the hash) is a
  // heading under pedantic and merely a paragraph normally.
  expect(compile('#hello', {pedantic: false})).toContain('<p>#hello</p>')
  expect(compile('#hello', {pedantic: true})).toContain('<h1 id="hello">')
})

test("marked's footnote switch takes effect", () => {
  const doc = 'text[^1]\n\n[^1]: note'
  expect(compile(doc, {footnote: true})).toContain('data-footnote-ref')
  expect(compile(doc, {footnote: false})).not.toContain('data-footnote-ref')
})

test("marked's footnote switch and gfm are independent", () => {
  // marked@18 has no footnotes of its own; marked-footnote provides them. The extension must
  // not hang off the gfm switch — otherwise turning footnotes off would mean turning tables
  // and strikethrough off as well.
  const doc = 'text[^1]\n\n[^1]: note'
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  // footnotes off, tables unchanged
  expect(compile(table, {footnote: false})).toContain('<table>')
  // gfm off, footnotes unchanged
  expect(compile(doc, {gfm: false})).toContain('data-footnote-ref')
})

test('the marked compiler registers itself on mdv.compilers', () => {
  const mdv = (globalThis as unknown as {
    mdv: {compilers: Record<string, {create: unknown}>}
  }).mdv
  expect(mdv.compilers['marked'].create).toBe(createMarkedCompiler)
  expect(createMarkedCompiler({...defaults}).name).toBe('marked')
})
