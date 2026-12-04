import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'

/**
 * The content script's styling conventions.
 *
 * CSS cannot be rendered in a unit test, but the **conventions** can be asserted: each of
 * these is a trap already stepped on (#286 swallowing the page's styles, #317 wrapping in
 * the raw view, the footnote label being visible). Keeping the assertion here means the next
 * person cannot quietly change them back.
 */
const css = readFileSync(resolve('src/content/index.css'), 'utf8')

/** Strip the comments — mentioning the old spelling inside a comment does not count. */
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Get the rule block for a selector (from the first `{` to its matching `}`). */
function rule(selector: string): string {
  // The selector must be followed by `{` or `,` — otherwise `#_html` would match
  // `#_html, #_toc`.
  const pattern = new RegExp(
    '(^|[},])\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?=[,{])',
    'm'
  )
  const match = pattern.exec(rules)
  if (!match) return ''
  const start = rules.indexOf('{', match.index + match[0].length - 1)
  if (start < 0) return ''
  let depth = 0
  for (let i = start; i < rules.length; i++) {
    if (rules[i] === '{') depth++
    if (rules[i] === '}') {
      depth--
      if (depth === 0) return rules.slice(start, i + 1)
    }
  }
  return ''
}

test('#286: no more !important overrides of the page own html / body', () => {
  expect(rules).not.toMatch(/html,\s*body\s*\{[^}]*!important/)
  expect(rule('html, body')).toBe('')
})

test('#286: the extension root containers still fill the available width', () => {
  expect(rule('#_html')).toContain('width: 100%')
  expect(rule('#_html')).toContain('max-width: 100%')
  // The selector must not be matched by prefix (#_html vs #_html, #_toc)
  expect(rule('#_html')).not.toContain('#_toc')
})

test('#286: the body margin is zeroed only when the extension really rendered', () => {
  // After removing `html, body { margin: 0 !important }`, the browser's default 8px shrinks
  // the whole view — this rule brings it back, but only while the extension rendered.
  expect(rule('body:has(> #_html, > #_markdown)')).toContain('margin: 0')
})

test('#317: the raw view does not wrap, it scrolls horizontally', () => {
  // The rule is scoped to the raw view container
  expect(rule('#_markdown > pre > code')).toContain('white-space: pre')
  expect(rule('#_markdown > pre > code')).not.toContain('pre-wrap')
  expect(rule('#_markdown')).toContain('overflow-x: auto')
})

test('#317: a wide table does not break the page', () => {
  expect(rule('.markdown-theme table')).toContain('overflow-x: auto')
})

test('.sr-only: the footnote heading is for screen readers only', () => {
  const srOnly = rule('.sr-only')
  expect(srOnly).toContain('position: absolute')
  expect(srOnly).toContain('width: 1px')
  expect(srOnly).toContain('height: 1px')
  expect(srOnly).toContain('overflow: hidden')
  expect(srOnly).toContain('clip: rect(0, 0, 0, 0)')
})
