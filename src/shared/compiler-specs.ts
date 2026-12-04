/**
 * The defaults and descriptions of the three compilers. Pure data.
 *
 * The values are taken verbatim from the old
 * `background/compilers/{markdown-it,marked,remark}.js`. Differences from that version
 * (all of them **defaults**, not new options):
 *
 * - `footnote: true` (markdown-it) — spec §11 item 13;
 * - `cjk: true` — removes the extra space a hard-wrapped CJK paragraph got, see the note
 *   at `cjk` below;
 * - `tasklists: true` — matches GitHub;
 * - `attrs: true` — the attribute whitelist is hard-coded in the compiler, it is not a
 *   user switch.
 *
 * ⚠️ **Changing a default only affects two cases: a fresh install, and the "Defaults"
 * button.** Defaults are frozen into storage key by key on first run (`storage.ts` does
 * "read → fill defaults per key → migrate → write back"), and from then on the popup gets
 * the stored values. That is why there is **no storage migration**: the old default of
 * each of these options is `false`, which is **indistinguishable** in storage from "the
 * user deliberately turned it off", and a value-comparison migration would turn it on for
 * people who explicitly refused it. The cost is that new and existing users of the same
 * version behave differently — when debugging, ask "fresh install or existing user?"
 * first.
 *
 * ⚠️ **The value of `description` is an i18n message key, not the text itself**
 * (`_locales/<lang>/messages.json`, see `popup/i18n.js`).
 * The background passes the key to the popup unchanged, and **translation only happens in
 * the UI layer** — the background does not need to know the language. Adding an option
 * means adding the message to `_locales/en` **and** `_locales/zh_CN` at the same time,
 * otherwise the UI shows the key itself (`t()`'s fallback, see `popup/i18n.js`).
 */

export type CompilerSpec = {
  name: string
  defaults: Record<string, unknown>
  /** Option name → i18n message key. */
  description: Record<string, string>
}

export const compilerSpecs: Record<string, CompilerSpec> = Object.freeze({
  'markdown-it': Object.freeze({
    name: 'markdown-it',
    defaults: Object.freeze({
      breaks: false,
      html: true,
      linkify: true,
      typographer: false,
      xhtmlOut: false,
      langPrefix: 'language-',
      quotes: '“”‘’',
      // plugins
      abbr: false,
      // `attrs` is on by default, but the **attribute whitelist** is hard-coded in the
      // compiler (see `src/content/compilers/markdown-it.ts`) — the plugin's default
      // `allowedAttributes: []` means "allow everything", which lets a document write
      // `{.x onclick=alert(1)}`. The whitelist is not a user switch, so it is not in
      // `defaults`.
      attrs: true,
      // Fixes hard-wrapped CJK text: a `\n` between CJK characters is rendered as a space
      // by the browser. Unrelated to `breaks` — this removes the **soft break**, not a
      // `<br>`.
      cjk: true,
      deflist: false,
      footnote: true,
      ins: false,
      mark: false,
      sub: false,
      sup: false,
      tasklists: true,
      alerts: true,
    }),
    description: Object.freeze({
      breaks: 'compiler_mdit_breaks',
      html: 'compiler_mdit_html',
      linkify: 'compiler_mdit_linkify',
      typographer: 'compiler_mdit_typographer',
      xhtmlOut: 'compiler_mdit_xhtml_out',
      // plugins
      abbr: 'compiler_mdit_abbr',
      attrs: 'compiler_mdit_attrs',
      cjk: 'compiler_mdit_cjk',
      deflist: 'compiler_mdit_deflist',
      footnote: 'compiler_mdit_footnote',
      ins: 'compiler_mdit_ins',
      mark: 'compiler_mdit_mark',
      sub: 'compiler_mdit_sub',
      sup: 'compiler_mdit_sup',
      tasklists: 'compiler_mdit_tasklists',
      alerts: 'compiler_mdit_alerts',
    }),
  }),
  marked: Object.freeze({
    name: 'marked',
    defaults: Object.freeze({
      breaks: false,
      gfm: true,
      pedantic: false,
      // plugins
      // marked@18 has no footnote support of its own; marked-footnote provides it.
      // It gets its own switch: turning footnotes off should not mean turning GFM off
      // as well (GFM also covers tables and strikethrough).
      footnote: true,
      linkify: true,
      smartypants: false,
      alerts: true,
    }),
    description: Object.freeze({
      breaks: 'compiler_marked_breaks',
      gfm: 'compiler_marked_gfm',
      pedantic: 'compiler_marked_pedantic',
      // plugins
      footnote: 'compiler_marked_footnote',
      linkify: 'compiler_marked_linkify',
      smartypants: 'compiler_marked_smartypants',
      alerts: 'compiler_marked_alerts',
    }),
  }),
  remark: Object.freeze({
    name: 'remark',
    defaults: Object.freeze({
      breaks: false,
      gfm: true,
      // Kept: remark-html 16 still supports this option with the same semantics as
      // before (spec §11 item 14).
      sanitize: false,
      alerts: true,
    }),
    description: Object.freeze({
      breaks: 'compiler_remark_breaks',
      gfm: 'compiler_remark_gfm',
      sanitize: 'compiler_remark_sanitize',
      alerts: 'compiler_remark_alerts',
    }),
  }),
})
