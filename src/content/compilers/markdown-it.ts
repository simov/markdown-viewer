/**
 * The markdown-it compiler.
 *
 * Options are fixed at creation time; `compile` only receives the markdown source.
 *
 * Anchors: markdown-it-anchor's `slugify` is backed by github-slugger. The whole
 * compiler shares **one** Slugger instance, reset before every compile, so duplicate
 * headings in one document get unique ids like `a` / `a-1` (the old implementation
 * created a new Slugger inside the slugify callback, which meant no deduplication at
 * all).
 */
import MarkdownIt from 'markdown-it'
import type {MarkdownIt as MarkdownItInstance, MarkdownItOptions, Token} from 'markdown-it'
import anchor from 'markdown-it-anchor'
import abbr from 'markdown-it-abbr'
import attrs from 'markdown-it-attrs'
import cjkBreaks from 'markdown-it-cjk-breaks'
import deflist from 'markdown-it-deflist'
import footnote from 'markdown-it-footnote'
import ins from 'markdown-it-ins'
import mark from 'markdown-it-mark'
import sub from 'markdown-it-sub'
import sup from 'markdown-it-sup'
import tasklists from 'markdown-it-task-lists'
import Slugger from 'github-slugger'
import type {Compiler} from '../../types/compiler'
import {ensureNamespace} from '../namespace'
import {ALERT_CLOSE_HTML, alertOpenHtml, matchAlert} from '../../shared/alerts'

/**
 * Find the `blockquote_close` matching a `blockquote_open`.
 *
 * Blockquotes can nest, so they have to be matched by depth rather than by taking the
 * next close.
 */
function findBlockquoteClose(tokens: Token[], start: number): number {
  let level = 0
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].type === 'blockquote_open') {
      level++
    } else if (tokens[i].type === 'blockquote_close') {
      level--
      if (level === 0) return i
    }
  }
  return -1
}

/**
 * GitHub Alerts: rewrite a `> [!NOTE]` blockquote into an alert container.
 *
 * **`markdown-it-alert` is not used**: its class prefix is hard-coded to `alert` and its
 * default kinds are info / warning / error / danger / tip / success — not one of them
 * matches GitHub's note / tip / important / warning / caution, so not a single rule in
 * `github-markdown-css` would apply. Writing it here keeps the markup character-for-
 * character identical to remark's (which uses `remark-alerts`).
 *
 * Approach: a core rule recognises an alert blockquote and replaces `blockquote_open` /
 * `blockquote_close` with two html_block tokens (the opening div + title, and the closing
 * `</div>`), dropping the `[!KIND]` marker from the first text token.
 */
function useAlerts(md: MarkdownItInstance): void {
  md.core.ruler.push('markdown_viewer_alerts', (state) => {
    const tokens = state.tokens
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i]
      if (open.type !== 'blockquote_open') continue
      const close = findBlockquoteClose(tokens, i)
      if (close < 0) continue
      // The first child has to be a paragraph — the alert marker sits on its first line.
      const paragraph = tokens[i + 1]
      const inline = tokens[i + 2]
      if (!paragraph || paragraph.type !== 'paragraph_open') continue
      if (!inline || inline.type !== 'inline') continue
      // The marker must be in the first text token (`> [!NOTE] **bold**` starts with a
      // text token `[!NOTE] `).
      const children = inline.children
      if (!children) continue
      const first = children[0]
      if (!first || first.type !== 'text') continue
      const match = matchAlert(first.content)
      if (!match) continue

      // Drop the marker, the body continues after it.
      first.content = match.rest
      // markdown-it puts the line break in a separate softbreak token; the break left
      // over from the marker line has to go as well (otherwise the body starts with an
      // extra newline).
      if (!match.rest && children[1]?.type === 'softbreak') {
        children.splice(1, 1)
      }

      open.type = 'html_block'
      open.tag = ''
      open.nesting = 0
      open.content = alertOpenHtml(match.kind, match.title)
      const closeToken = tokens[close]
      closeToken.type = 'html_block'
      closeToken.tag = ''
      closeToken.nesting = 0
      closeToken.content = ALERT_CLOSE_HTML
    }
  })
}

/**
 * Create a markdown-it instance.
 *
 * A missing boolean option counts as false (not configured means not enabled); a missing
 * string option (`langPrefix` / `quotes`) keeps markdown-it's own default.
 */
export function createMarkdownItCompiler(options: Record<string, unknown>): Compiler {
  const slugger = new Slugger()

  const mdOptions: MarkdownItOptions = {
    breaks: Boolean(options.breaks),
    html: Boolean(options.html),
    linkify: Boolean(options.linkify),
    typographer: Boolean(options.typographer),
    xhtmlOut: Boolean(options.xhtmlOut),
  }
  if (typeof options.langPrefix === 'string') mdOptions.langPrefix = options.langPrefix
  if (typeof options.quotes === 'string') mdOptions.quotes = options.quotes

  const md = new MarkdownIt(mdOptions).use(anchor, {
    slugify: (text: string) => slugger.slug(text),
    // tabindex off: `addAnchors` uses `/<h[1-6] id="(.*?)">/g`, which requires the id to
    // come **immediately after** `<hN ` — one extra attribute and the id is not captured,
    // so no anchor link is generated. (`renderToc` has been independent of attribute order
    // and tolerant of extra attributes since R1.)
    tabIndex: false,
    // Do not throw on duplicate explicit ids. The plugin defaults to
    // `failOnNonUnique: true`, while markdown-it-attrs writes ids without checking
    // uniqueness — when the two collide the plugin throws, which inside a content script
    // is an uncaught exception and the whole document fails to render. With it off,
    // duplicate ids degrade to a `xxx-1` suffix.
    // The plugin's own README recommends exactly this: turn it off when another plugin
    // assigns ids.
    failOnNonUnique: false,
  })

  if (options.abbr) md.use(abbr)
  if (options.attrs) {
    // **A whitelist is mandatory**: the plugin defaults to `allowedAttributes: []`,
    // which means "allow everything", and its own README uses
    // `{.x onclick=alert('hello')}` as an example. This extension exists to open
    // **documents someone else wrote**, so it must not allow everything.
    //
    // The whitelist is a **plugin option, not a user switch**: the popup only renders
    // boolean options (`typeof state.options[key] === 'boolean'`), and making it a switch
    // would pollute the storage shape.
    //
    // `href` / `src` / `on*` are excluded; `style` stays because `{style="width:50%"}`
    // is a real use case (and `expression()` no longer executes in modern browsers).
    md.use(attrs, {
      allowedAttributes: ['id', 'class', 'style', 'title', 'width', 'height', 'align'],
    })
  }
  if (options.cjk) md.use(cjkBreaks)
  if (options.deflist) md.use(deflist)
  if (options.footnote) md.use(footnote)
  if (options.ins) md.use(ins)
  if (options.mark) md.use(mark)
  if (options.sub) md.use(sub)
  if (options.sup) md.use(sup)
  if (options.tasklists) md.use(tasklists)
  if (options.alerts) useAlerts(md)

  return {
    name: 'markdown-it',
    compile: (markdown: string) => {
      slugger.reset()
      return md.render(markdown)
    },
  }
}

/**
 * Register into the global namespace.
 *
 * `ensureNamespace()` is used instead of an inline
 * `globalThis.mdv ??= {compilers: {}, features: {}}`: that form only creates both keys
 * when the **whole object** is missing. Once the namespace exists but lacks `compilers`
 * (because another bundle created an incomplete one first), a later
 * `.compilers[...] = …` is a TypeError and the compiler bundle explodes on import.
 */
ensureNamespace().compilers['markdown-it'] = {
  create: createMarkdownItCompiler,
}
