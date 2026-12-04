import {expect, test} from 'bun:test'
import {addAnchors} from '../../src/shared/anchors'

test('addAnchors adds an anchor link to a heading', () => {
  expect(addAnchors('<h1 id="a">A</h1>')).toContain('<a class="anchor" name="a" href="#a">')
})

test('addAnchors keeps the original heading', () => {
  const html = addAnchors('<h2 id="b">B</h2>')
  expect(html).toContain('<h2 id="b">')
  expect(html).toContain('</a>')
})

test('addAnchors returns the input unchanged when there are no headings', () => {
  expect(addAnchors('<p>text</p>')).toBe('<p>text</p>')
})
