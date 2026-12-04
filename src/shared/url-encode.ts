/**
 * Encoding spaces in URLs (upstream #242).
 *
 * Images and links in Markdown may contain spaces:
 *
 * ```markdown
 * ![image](my image.png)
 * [document](some file.md)
 * ```
 *
 * The compiler writes them into `src` / `href` verbatim, so the browser requests a
 * literal "path with spaces" — and most servers answer 404.
 *
 * **Only the values of `src` / `href` are touched, and only spaces.**
 *
 * - Only attribute values: the space in `alt="a b.png"` is **description text**, not part
 *   of a URL; encoding it would be wrong.
 * - Only spaces: `%` is the escape character (`%20` already is a space), so encoding again
 *   turns it into `%2520` — a file name that literally contains `%20`.
 *   So `%` is **left alone** here and an existing `%20` survives as-is.
 *
 * External absolute URLs (`https://x.test/a b`) are encoded too: the space is part of the
 * URL, not "a relative path within the page".
 *
 * ## Why the search only looks inside **real tags**
 *
 * HTML inside code blocks is compiled into the output as well, and **the compilers escape
 * `<` but not quotes** (remark goes through hast-util-to-html, which only escapes `&` and
 * `<`):
 *
 * ```html
 * <code>&lt;img src="a b.png"&gt;</code>
 * ```
 *
 * That `src="a b.png"` is **body text**, not an attribute value — encoding it would
 * silently rewrite the code sample the user is looking at. So this scans tags, not body
 * text: a `<` in body text has already been escaped to `&lt;` and cannot match a tag.
 */

/**
 * A real tag: `<name …>`.
 *
 * The attribute part allows a `>` inside quotes, hence
 * `(?:[^>"']|"[^"]*"|'[^']*')*` (quoted content is consumed as a whole).
 */
const TAG = /<([a-zA-Z][a-zA-Z0-9:._-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g

/**
 * One attribute inside a tag: a name plus an optional `=value`.
 *
 * Quoted values are consumed **as a whole** (`"[^"]*"` / `'[^']*'`) — that way the match
 * cannot land inside another attribute's value (the `src=` in `alt='see src="a b"'` is not
 * an attribute).
 */
const ATTRIBUTE = /([^\s=/>]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g

/** A space in an attribute value → `%20`. */
function encodeValue(value: string): string {
  return value.replace(/ /g, '%20')
}

/**
 * The attribute part of a tag: turn the spaces in the **values** of `src` / `href` into
 * `%20`.
 *
 * Every other attribute (`alt` / `title` / `data-*`) is kept as-is — quotes and whitespace
 * included.
 */
function encodeAttributeValues(attrs: string): string {
  let out = ''
  let copied = 0
  ATTRIBUTE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTRIBUTE.exec(attrs)) !== null) {
    const name = match[1]
    const equals = match[2]
    const doubleQuoted = match[3]
    const singleQuoted = match[4]
    const unquoted = match[5]
    const value = doubleQuoted ?? singleQuoted ?? unquoted
    if ((name === 'src' || name === 'href') && value !== undefined && equals !== undefined) {
      out += attrs.slice(copied, match.index)
      const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : ''
      out += name + equals + quote + encodeValue(value) + quote
    } else {
      // Not a URL attribute: copy the whole span verbatim (quotes and whitespace too).
      out += attrs.slice(copied, ATTRIBUTE.lastIndex)
    }
    copied = ATTRIBUTE.lastIndex
  }
  out += attrs.slice(copied)
  return out
}

/**
 * Turn the spaces in the `src` / `href` attribute values of an HTML string into `%20`.
 *
 * Every other attribute (`alt` / `title` / `data-*`), the body text and code blocks are
 * left untouched.
 */
export function encodeUrls(html: string): string {
  return html.replace(
    TAG,
    (_tag: string, name: string, attrs: string) => '<' + name + encodeAttributeValues(attrs) + '>'
  )
}
