import {expect, test} from 'bun:test'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {createMarkdownItCompiler} from '../../src/content/compilers/markdown-it'

const defaults = compilerSpecs['markdown-it'].defaults

function compile(markdown: string, overrides: Record<string, unknown> = {}): string {
  return createMarkdownItCompiler({...defaults, ...overrides}).compile(markdown)
}

test('markdown-it headings carry an id', () => {
  expect(compile('# Hello')).toContain('<h1 id="hello">')
})

test('markdown-it does not let duplicate headings collide', () => {
  // One Slugger instance spans the whole document, so the second heading with the same name
  // gets a-1
  const html = compile('# A\n\n# A')
  expect(html).toContain('<h1 id="a">')
  expect(html).toContain('<h1 id="a-1">')
})

test('markdown-it recomputes ids from scratch on every compile', () => {
  // The Slugger is reset before each compile, so the second pass cannot continue the previous
  // pass's count
  const compiler = createMarkdownItCompiler({...defaults})
  expect(compiler.compile('# A')).toContain('<h1 id="a">')
  expect(compiler.compile('# A')).toContain('<h1 id="a">')
})

test('markdown-it renders tables', () => {
  expect(compile('| a | b |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>')
})

test('markdown-it renders footnotes', () => {
  const html = compile('text[^1]\n\n[^1]: note')
  expect(html).toContain('class="footnote-ref"')
  expect(html).toContain('class="footnotes"')
})

test('markdown-it renders task lists', () => {
  // tasklists is **on** by default (matching GitHub), so no override is passed here.
  expect(compile('- [x] done')).toContain('type="checkbox"')
  // Turning it off removes the checkbox — proving the switch is really honoured
  expect(compile('- [x] done', {tasklists: false})).not.toContain('type="checkbox"')
})

test('a hard-wrapped CJK line does not gain a space (cjk on by default)', () => {
  // With breaks off, a `\n` (soft break) is rendered as a newline in the text, which the browser
  // shows as a space. Chinese paragraphs are often hard-wrapped to the width, giving
  // "character space character" — the cjk plugin **removes** that soft break.
  // Note it is unrelated to `breaks`: it removes the soft break, not a `<br>`.
  expect(compile('中文\n换行')).toContain('中文换行')
  // Turning it off shows the newline is still there (the browser displays it as a space)
  expect(compile('中文\n换行', {cjk: false})).toContain('中文\n换行')
  // But a soft break between Latin words **must not** be eaten (or English paragraphs would glue
  // into one line)
  expect(compile('hello\nworld')).toContain('hello\nworld')
})

test('attrs only lets through the whitelisted attributes', () => {
  // The plugin's default `allowedAttributes: []` means "allow everything", which lets a document
  // write `{.x onclick=alert(1)}`. This extension opens .md files other people wrote, so it has
  // to be narrowed.
  expect(compilerSpecs['markdown-it'].defaults.attrs).toBe(true)

  const html = compile('# Hi {.lead #top onclick="alert(1)"}')
  expect(html).toContain('class="lead"')
  expect(html).toContain('id="top"')
  expect(html).not.toContain('onclick')
})

test("markdown-it's html option escapes raw HTML when false", () => {
  const html = compile('<b>x</b>', {html: false})
  expect(html).not.toContain('<b>')
  expect(html).toContain('&lt;b&gt;')
  // And the other way round: when it is on, raw HTML goes through — proving the switch is
  // really honoured
  expect(compile('<b>x</b>', {html: true})).toContain('<b>x</b>')
})

test("markdown-it's plugin switches take effect", () => {
  expect(compile('text[^1]\n\n[^1]: note', {footnote: false})).not.toContain('footnote')
  // And the other way round: when it is on there are footnotes — proving the switch is really
  // honoured
  expect(compile('text[^1]\n\n[^1]: note', {footnote: true})).toContain('footnote')
})

test('markdown-it options are fixed at creation time', () => {
  // Early binding: createMarkdownItCompiler() takes a snapshot of the options and compile() only
  // ever uses that snapshot. The caller mutating its own options object afterwards does not
  // affect a compiler that already exists (the three compilers must share this contract;
  // marked / remark behave the same way).
  const options = {...defaults}
  const compiler = createMarkdownItCompiler(options)
  expect(compiler.compile('<b>x</b>')).toContain('<b>x</b>')
  options.html = false
  expect(compiler.compile('<b>x</b>')).toContain('<b>x</b>')
})

/* ------------------------------------------------------------------ *
 * Every boolean option needs a test proving "flip it and the output changes".
 * The option list comes from the defaults in src/shared/compiler-specs.ts.
 * ------------------------------------------------------------------ */

test("markdown-it's breaks switch takes effect", () => {
  expect(compile('a\nb', {breaks: true})).toContain('<br>')
  expect(compile('a\nb', {breaks: false})).not.toContain('<br>')
})

test("markdown-it's linkify switch takes effect", () => {
  expect(compile('see http://example.com', {linkify: true})).toContain('<a href="http://example.com">')
  expect(compile('see http://example.com', {linkify: false})).not.toContain('<a href=')
})

test("markdown-it's typographer switch takes effect", () => {
  // With it on, quotes become curly quotes and -- becomes an en dash
  expect(compile('"quoted"', {typographer: true})).toContain('“')
  expect(compile('"quoted"', {typographer: false})).toContain('&quot;quoted&quot;')
})

test("markdown-it's xhtmlOut switch takes effect", () => {
  // xhtmlOut writes <br> as <br />
  expect(compile('a\nb', {breaks: true, xhtmlOut: true})).toContain('<br />')
  expect(compile('a\nb', {breaks: true, xhtmlOut: false})).not.toContain('<br />')
})

test("markdown-it's abbr switch takes effect", () => {
  expect(compile('*[HTML]: HyperText\n\nHTML', {abbr: true})).toContain('<abbr title="HyperText">')
  expect(compile('*[HTML]: HyperText\n\nHTML', {abbr: false})).not.toContain('<abbr')
})

test("markdown-it's attrs switch takes effect", () => {
  // Only with attrs on is the explicit {#custom} id honoured
  expect(compile('# header {#custom}', {attrs: true})).toContain('<h1 id="custom">')
  expect(compile('# header {#custom}', {attrs: false})).not.toContain('id="custom"')
})

test("markdown-it's cjk switch takes effect", () => {
  // With cjk on, a newline between CJK characters is not turned into a break
  expect(compile('中\n文', {breaks: true, cjk: true})).not.toContain('<br>')
  expect(compile('中\n文', {breaks: true, cjk: false})).toContain('<br>')
})

test("markdown-it's deflist switch takes effect", () => {
  expect(compile('term\n: definition', {deflist: true})).toContain('<dl>')
  expect(compile('term\n: definition', {deflist: false})).not.toContain('<dl>')
})

test("markdown-it's ins switch takes effect", () => {
  expect(compile('++text++', {ins: true})).toContain('<ins>text</ins>')
  expect(compile('++text++', {ins: false})).not.toContain('<ins>')
})

test("markdown-it's mark switch takes effect", () => {
  expect(compile('==text==', {mark: true})).toContain('<mark>text</mark>')
  expect(compile('==text==', {mark: false})).not.toContain('<mark>')
})

test("markdown-it's sub switch takes effect", () => {
  expect(compile('~text~', {sub: true})).toContain('<sub>text</sub>')
  expect(compile('~text~', {sub: false})).not.toContain('<sub>')
})

test("markdown-it's sup switch takes effect", () => {
  expect(compile('^text^', {sup: true})).toContain('<sup>text</sup>')
  expect(compile('^text^', {sup: false})).not.toContain('<sup>')
})

test('markdown-it does not throw on a duplicated explicit id (failOnNonUnique: false)', () => {
  // attrs writes an explicit id onto the heading. anchor defaults to failOnNonUnique: true, so
  // two headings writing the same {#dup} make the plugin throw — inside the content script that
  // is an uncaught exception and the whole document fails to render. With false, a duplicate id
  // degrades into a -1 suffix.
  const html = compile('# A {#dup}\n\n# B {#dup}', {attrs: true})
  expect(html).toContain('<h1 id="dup">')
  expect(html).toContain('<h1 id="dup-1">')
})

test('the markdown-it compiler registers itself on mdv.compilers', () => {
  const mdv = (globalThis as unknown as {
    mdv: {compilers: Record<string, {create: unknown}>}
  }).mdv
  expect(mdv.compilers['markdown-it'].create).toBe(createMarkdownItCompiler)
  expect(createMarkdownItCompiler({...defaults}).name).toBe('markdown-it')
})
