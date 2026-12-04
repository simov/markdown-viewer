import {expect, test} from 'bun:test'
import {renderToc} from '../../src/shared/toc'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {createMarkedCompiler} from '../../src/content/compilers/marked'
import {createRemarkCompiler} from '../../src/content/compilers/remark'

test('renderToc extracts the heading links', () => {
  const toc = renderToc('<h1 id="a">A</h1><h2 id="b">B</h2>')
  expect(toc).toContain('href="#a"')
  expect(toc).toContain('href="#b"')
})

test('renderToc nests by heading level', () => {
  const toc = renderToc('<h1 id="a">A</h1><h2 id="b">B</h2>')
  // h2 is one level deeper than h1
  expect(toc).toBe(
    '<div class="_ul"><a href="#a">A</a></div>' +
    '<div class="_ul"><div class="_ul"><a href="#b">B</a></div></div>'
  )
})

test('renderToc drops link tags inside a heading', () => {
  const toc = renderToc('<h1 id="a">A <a href="#x">link</a></h1>')
  expect(toc).toBe('<div class="_ul"><a href="#a">A link</a></div>')
})

test('renderToc returns an empty string when there are no headings', () => {
  expect(renderToc('<p>no headers</p>')).toBe('')
})

/* ------------------------------------------------------------------ *
 * The footnote label heading (Task 7 R1)
 *
 * The footnote output of the three compilers, measured:
 * - markdown-it: has no such heading at all (markdown-it-footnote does not emit one)
 * - marked:      `<h2 id="footnote-label" class="sr-only">Footnotes</h2>` (id first)
 * - remark:      `<h2 class="sr-only" id="footnote-label">Footnotes</h2>` (class first)
 *
 * The old regexp required ` id="..."` to follow `<hN ` immediately, so:
 * - marked: the id was captured as `footnote-label" class="sr-only` (class leaked into the id)
 * - remark: nothing matched at all
 * The ToC therefore differed between the three compilers. It is now excluded by id.
 * ------------------------------------------------------------------ */

const FOOTNOTE_MARKDOWN = 'text[^1]\n\n[^1]: note'

test("marked's footnote label is not in the ToC", () => {
  const html = createMarkedCompiler({...compilerSpecs.marked.defaults}).compile(FOOTNOTE_MARKDOWN)
  // Precondition: the heading really is in the HTML (the exclusion does not pass merely
  // because the heading is absent).
  expect(html).toContain('<h2 id="footnote-label" class="sr-only">Footnotes</h2>')
  expect(renderToc(html)).not.toContain('Footnotes')
})

test("remark's footnote label is not in the ToC", () => {
  const html = createRemarkCompiler({...compilerSpecs.remark.defaults}).compile(FOOTNOTE_MARKDOWN)
  expect(html).toContain('<h2 class="sr-only" id="footnote-label">Footnotes</h2>')
  expect(renderToc(html)).not.toContain('Footnotes')
})

test('attribute order does not affect id capture: class first still lands in the ToC', () => {
  const toc = renderToc('<h2 class="c" id="x">X</h2>')
  expect(toc).toBe('<div class="_ul"><div class="_ul"><a href="#x">X</a></div></div>')
})

test('id first, class after: the captured id is not polluted by the class', () => {
  const toc = renderToc('<h2 id="x" class="c">X</h2>')
  expect(toc).toContain('href="#x"')
  expect(toc).not.toContain('sr-only')
})

test('a heading without an id is not in the ToC (nothing to link to)', () => {
  expect(renderToc('<h2>no id</h2>')).toBe('')
})
