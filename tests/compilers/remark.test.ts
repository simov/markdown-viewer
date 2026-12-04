import {expect, test} from 'bun:test'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {createRemarkCompiler} from '../../src/content/compilers/remark'

const defaults = compilerSpecs.remark.defaults

function compile(markdown: string, overrides: Record<string, unknown> = {}): string {
  return createRemarkCompiler({...defaults, ...overrides}).compile(markdown)
}

test('remark headings carry an id', () => {
  expect(compile('# Hello')).toContain('<h1 id="hello">')
})

test('remark does not let duplicate headings collide', () => {
  const html = compile('# A\n\n# A')
  expect(html).toContain('<h1 id="a">')
  expect(html).toContain('<h1 id="a-1">')
})

test('remark recomputes ids from scratch on every compile', () => {
  // The processor is reused, so the slugger state must not leak into the second compile:
  // the second pass has to start over from a / a-1, not a-1 / a-2.
  const compiler = createRemarkCompiler({...defaults})
  const first = compiler.compile('# A\n\n# A')
  const second = compiler.compile('# A\n\n# A')
  expect(second).toBe(first)
  expect(second).toContain('<h1 id="a">')
  expect(second).toContain('<h1 id="a-1">')
})

test('remark options are fixed at creation time', () => {
  // Early binding: createRemarkCompiler() takes a snapshot of the options and compile() only
  // ever uses that snapshot. The caller mutating its own options object afterwards does not
  // affect a compiler that already exists (the three compilers must share this contract;
  // markdown-it / marked behave the same way).
  const options = {...defaults}
  const compiler = createRemarkCompiler(options)
  expect(compiler.compile('| a | b |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>')
  options.gfm = false
  expect(compiler.compile('| a | b |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>')
})

test('remark renders GFM tables', () => {
  expect(compile('| a | b |\n| --- | --- |\n| 1 | 2 |')).toContain('<table>')
})

test('remark renders GFM footnotes', () => {
  const html = compile('text[^1]\n\n[^1]: note')
  expect(html).toContain('id="user-content-fn-1"')
  expect(html).toContain('data-footnote-ref')
})

test("remark's gfm switch takes effect", () => {
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  expect(compile(table)).toContain('<table>')
  expect(compile(table, {gfm: false})).not.toContain('<table>')
})

test("remark's breaks switch takes effect", () => {
  expect(compile('a\nb', {breaks: true})).toContain('<br>')
  expect(compile('a\nb', {breaks: false})).not.toContain('<br>')
})

test('remark lets raw HTML through when sanitize is false', () => {
  expect(compile('<b>x</b>', {sanitize: false})).toContain('<b>x</b>')
})

test('remark drops raw HTML when sanitize is true', () => {
  const html = compile('<b>x</b>', {sanitize: true})
  expect(html).not.toContain('<b>')
  expect(html).toContain('x')
})

test('the remark compiler registers itself on mdv.compilers', () => {
  const mdv = (globalThis as unknown as {
    mdv: {compilers: Record<string, {create: unknown}>}
  }).mdv
  expect(mdv.compilers['remark'].create).toBe(createRemarkCompiler)
  expect(createRemarkCompiler({...defaults}).name).toBe('remark')
})
