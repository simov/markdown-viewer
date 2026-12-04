/**
 * The marked compiler.
 *
 * Options are fixed at creation time; `compile` only receives the markdown source.
 *
 * marked 18's API is nothing like the old one: there is no `marked.marked()`, only the
 * `Marked` class. The old implementation called `new marked.marked(...)` while `marked`
 * was the `Marked` **class** — a class has no `.marked` method, so `new undefined(...)`
 * threw a TypeError. In other words, that path never worked.
 *
 * `Marked.use()` permanently changes the instance's defaults, so one instance cannot
 * serve two option sets — instances are therefore cached per option combination (the key
 * is a stable JSON form of the options object).
 */
import {Marked} from 'marked'
import {gfmHeadingId} from 'marked-gfm-heading-id'
import linkify from 'marked-linkify-it'
import {markedSmartypants} from 'marked-smartypants'
import markedFootnote from 'marked-footnote'
import type {Compiler} from '../../types/compiler'
import {ensureNamespace} from '../namespace'
import {ALERT_CLOSE_HTML, alertOpenHtml, matchAlert} from '../../shared/alerts'

/** A stable serialisation of the options object: keys sorted, so key order cannot split the cache. */
function optionKey(options: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(options).sort()) sorted[key] = options[key]
  return JSON.stringify(sorted)
}

export function createMarkedCompiler(options: Record<string, unknown>): Compiler {
  // Options are bound at creation time (early binding): take a snapshot first and only
  // ever use that snapshot. A caller mutating its own options object afterwards cannot
  // affect an already created compiler — markdown-it and remark bind early too, and all
  // three compilers have to honour the same contract.
  const opts = {...options}
  const key = optionKey(opts)

  // Instance cache: once the key is fixed this Map holds at most one entry. It exists so
  // that repeated `compile()` calls reuse the same Marked instance instead of rebuilding
  // the tokenizer / renderer every time.
  const instances = new Map<string, Marked>()

  function instance(): Marked {
    const cached = instances.get(key)
    if (cached) return cached

    const marked = new Marked({
      breaks: Boolean(opts.breaks),
      gfm: Boolean(opts.gfm),
      pedantic: Boolean(opts.pedantic),
    })

    // gfmHeadingId is the only source of heading ids in marked ≥13 and must always be on.
    marked.use(gfmHeadingId())
    // marked has no footnote support of its own; marked-footnote provides it.
    // It hangs off its **own footnote switch** rather than following gfm — otherwise
    // turning footnotes off would also turn off tables and strikethrough.
    if (opts.footnote) marked.use(markedFootnote())
    if (opts.linkify) marked.use(linkify())
    if (opts.smartypants) marked.use(markedSmartypants())
    // GitHub Alerts: rewrite a `> [!NOTE]` blockquote into an alert container.
    // The markup is identical, character for character, to markdown-it and remark (see
    // src/shared/alerts.ts).
    if (opts.alerts) {
      marked.use({
        renderer: {
          blockquote(token) {
            const first = token.tokens[0]
            if (first?.type === 'paragraph') {
              const firstToken = first.tokens?.[0]
              if (firstToken?.type === 'text') {
                const match = matchAlert(firstToken.text)
                if (match) {
                  // Drop the marker, the body continues after it.
                  firstToken.text = match.rest
                  firstToken.raw = match.rest
                  first.text = match.rest
                  first.raw = match.rest
                  return (
                    alertOpenHtml(match.kind, match.title) +
                    this.parser.parse(token.tokens) +
                    ALERT_CLOSE_HTML
                  )
                }
              }
            }
            return '<blockquote>\n' + this.parser.parse(token.tokens) + '</blockquote>\n'
          },
        },
      })
    }

    instances.set(key, marked)
    return marked
  }

  return {
    name: 'marked',
    compile: (markdown: string) => instance().parse(markdown, {async: false}),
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
ensureNamespace().compilers['marked'] = {
  create: createMarkedCompiler,
}
