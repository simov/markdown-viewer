/**
 * The remark compiler.
 *
 * Options are fixed at creation time; `compile` only receives the markdown source.
 *
 * `remark@15` exports exactly one symbol, `remark` — a **processor factory**: calling
 * `remark()` returns a new processor with parse + stringify already wired up. The old
 * implementation referenced `remark.parse` / `remark.stringify`, both of which are
 * undefined, and unified silently ignores falsy plugins — so it looked like it "worked"
 * while nothing was actually attached.
 *
 * The `sanitize` option of `remark-html@16` still works with the same semantics as
 * before: `false` → let raw HTML through; `true` → drop raw HTML and apply the default
 * schema. It is passed through unchanged here.
 */
import {remark} from 'remark'
import gfm from 'remark-gfm'
import breaks from 'remark-breaks'
import slug from 'remark-slug'
import html from 'remark-html'
import alerts from 'remark-alerts'
import type {Compiler} from '../../types/compiler'
import {ensureNamespace} from '../namespace'
import {ALERT_ICONS} from '../../shared/alerts'

export function createRemarkCompiler(options: Record<string, unknown>): Compiler {
  const processor = remark()

  if (options.gfm) processor.use(gfm)
  if (options.breaks) processor.use(breaks)
  processor.use(slug)
  // GitHub Alerts: `remark-alerts` already uses `markdown-alert` as its class prefix, so
  // the markup it produces lines up exactly with `.markdown-alert*` in
  // github-markdown-css. The icons are passed explicitly (rather than using the library
  // defaults) so that all three compilers use the same strings.
  //
  // **With sanitize on, this diverges from the other two compilers**: `remark-html`'s
  // sanitizer strips `className` (and the raw HTML, so the icons go too), which turns an
  // alert into an unstyled box. **That is the defined semantics of `sanitize`** — it
  // strips the `language-*` of code blocks and the anchor classes as well; changing what
  // sanitize means for the sake of alerts would break existing configurations.
  // This fork is pinned by `tests/compilers/alerts.test.ts`; do not let it drift.
  if (options.alerts) processor.use(alerts, {icons: ALERT_ICONS})
  // `sanitize` is passed through: a missing key means false (let raw HTML through), which
  // matches the default in compilerSpecs.
  processor.use(html, {
    sanitize: options.sanitize === undefined ? false : options.sanitize,
  })

  return {
    name: 'remark',
    compile: (markdown: string) => processor.processSync(markdown).toString(),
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
ensureNamespace().compilers['remark'] = {
  create: createRemarkCompiler,
}
