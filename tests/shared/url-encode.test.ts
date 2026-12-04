import {expect, test} from 'bun:test'
import {encodeUrls} from '../../src/shared/url-encode'

test('a space in src is encoded as %20', () => {
  expect(encodeUrls('<img src="a b.png">')).toContain('a%20b.png')
})

test('a space in href is encoded as %20', () => {
  expect(encodeUrls('<a href="x y.md">')).toContain('x%20y.md')
})

test('an already encoded fragment is not encoded twice', () => {
  // There is no space inside %20, so it survives as-is — it must never become %2520.
  const html = encodeUrls('<img src="a%20b.png">')
  expect(html).toContain('a%20b.png')
  expect(html.match(/%20/g)).toHaveLength(1)
})

test('spaces in an external absolute URL are encoded too', () => {
  // The space is part of the URL (not a page path), so it still has to be encoded.
  expect(encodeUrls('<a href="https://x.test/a b">')).toContain('https://x.test/a%20b')
})

test('only the values of src / href are touched', () => {
  // Spaces in title / alt / data-* are not part of a URL and must not be changed.
  const html = encodeUrls('<img src="a b.png" alt="c d.png" title="e f.png">')
  expect(html).toContain('src="a%20b.png"')
  expect(html).toContain('alt="c d.png"')
  expect(html).toContain('title="e f.png"')
})

test('data-src is not src and is left alone', () => {
  expect(encodeUrls('<img data-src="a b.png">')).toContain('data-src="a b.png"')
})

test('single-quoted attribute values are encoded as well', () => {
  expect(encodeUrls("<img src='a b.png'>")).toContain('a%20b.png')
})

test('the input is returned unchanged when there is no URL attribute', () => {
  const html = '<p>a b c</p><code>x y</code>'
  expect(encodeUrls(html)).toBe(html)
})

test('several attributes are all encoded', () => {
  const html = encodeUrls('<a href="x y.md"><img src="a b.png"></a>')
  expect(html).toContain('x%20y.md')
  expect(html).toContain('a%20b.png')
})

test('HTML inside a code block is untouched (body text is not an attribute value)', () => {
  // remark goes through hast-util-to-html: it escapes `&` and `<` but **not quotes** — so
  // the `src="a b.png"` inside a code block looks exactly like an attribute value in the
  // HTML. Encoding it would silently rewrite the code sample the user is looking at.
  const html = '<code>&lt;img src="a b.png"&gt;</code>'
  expect(encodeUrls(html)).toBe(html)
})

test('a link inside a code block is untouched too', () => {
  const html = '<pre><code>&lt;a href="x y.md"&gt;link&lt;/a&gt;</code></pre>'
  expect(encodeUrls(html)).toBe(html)
})

test('a src= appearing inside another attribute value is untouched', () => {
  // The `src="a b"` inside the `alt` value is description text, not a URL.
  const html = '<img alt=\'see src="a b.png"\' src="c d.png">'
  const out = encodeUrls(html)
  expect(out).toContain('alt=\'see src="a b.png"\'')
  expect(out).toContain('src="c%20d.png"')
})

test('a > inside an attribute value does not disturb the following attributes', () => {
  const html = '<a title="a > b" href="c d.md">x</a>'
  const out = encodeUrls(html)
  expect(out).toContain('title="a > b"')
  expect(out).toContain('href="c%20d.md"')
})

test('the input is returned unchanged when there is no URL attribute (tags are not deformed)', () => {
  const html = '<h1 id="title">body</h1><p class="x">a b</p>'
  expect(encodeUrls(html)).toBe(html)
})
