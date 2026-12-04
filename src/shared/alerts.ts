/**
 * The shared GitHub Alerts implementation. Pure functions and constants.
 *
 * ## Why it is shared
 *
 * All three compilers (markdown-it / marked / remark) support GitHub's blockquote
 * alerts, and the markup they produce **has to be identical** — the styles
 * (`github-markdown-css`'s `.markdown-alert*`) only know one set of class names, so
 * three independent implementations are bound to disagree.
 *
 * remark uses `remark-alerts` (whose class prefix happens to be `markdown-alert`);
 * markdown-it and marked do the conversion themselves. The icons live here too and are
 * passed into the remark side explicitly through the `icons` option — that way all three
 * use the same strings instead of relying on "the library's current defaults happen to
 * match".
 *
 * ## The shape of the markup
 *
 * ```html
 * <div class="markdown-alert markdown-alert-note">
 * <p class="markdown-alert-title">…icon…Note</p>
 * <p>body</p>
 * </div>
 * ```
 *
 * The title is a `<p>` (not a `<div>`): `remark-alerts` produces a `<p>`, and since it is
 * the reference implementation the other two follow it.
 */

/** The five alert kinds GitHub supports. */
export const ALERT_KINDS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const

/**
 * Kind → icon (GitHub's octicon).
 *
 * These five SVGs are **copied verbatim** from `remark-alerts`' default icons
 * (`DEFAULT_GITHUB_ICONS` in `node_modules/remark-alerts/dist/index.mjs`).
 *
 * Why copy: the remark side passes this set **explicitly** through the `icons` option
 * rather than using the library defaults — that way all three compilers
 * (remark / markdown-it / marked) use the same strings instead of relying on "the
 * library's defaults happen not to have changed". `tests/compilers/alerts.test.ts` pins
 * this down (the rendered markup must be identical to remark using the library defaults).
 */
export const ALERT_ICONS: Record<string, string> = Object.freeze({
  note: '<svg class="octicon octicon-info mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  tip: '<svg class="octicon octicon-light-bulb mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path></svg>',
  important: '<svg class="octicon octicon-report mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  warning: '<svg class="octicon octicon-alert mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  caution: '<svg class="octicon octicon-stop mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
})

/**
 * The alert marker: `[!KIND]`, optionally followed by a custom title on the **same
 * line**.
 *
 * Equivalent, character for character, to `remark-alerts`' regexp (case-insensitive,
 * text after the marker on the same line counts as a custom title) — all three compilers
 * must use the same rule, otherwise one document renders differently under each.
 */
const ALERT_MARKER = new RegExp(
  '^\\[!(' + ALERT_KINDS.join('|') + ')\\]([^\\n\\r]*)',
  'i'
)

export type AlertMatch = {
  /** The kind (lower case): note / tip / important / warning / caution. */
  kind: string
  /** The title: the rest of the marker's line, or the capitalised kind when empty. */
  title: string
  /** The body after the marker (marker and leading whitespace removed). */
  rest: string
}

/**
 * Decide whether a piece of text is an alert marker.
 *
 * @param text the start of a paragraph (or an inline text node)
 */
export function matchAlert(text: string): AlertMatch | null {
  const match = ALERT_MARKER.exec(text)
  if (!match) return null
  const kind = match[1].toLowerCase()
  const custom = match[2].trim()
  return {
    kind,
    title: custom || kind.charAt(0).toUpperCase() + kind.slice(1),
    rest: text.slice(match[0].length).trimStart(),
  }
}

/**
 * Escape the HTML-sensitive characters in a title.
 *
 * Only `&` and `<` — the same escaping remark (the reference implementation) applies to
 * text nodes, so all three compilers produce the same title.
 */
function escapeHtml(text: string): string {
  return text.replace(/[&<]/g, (char) => (char === '&' ? '&amp;' : '&lt;'))
}

/**
 * The opening of an alert container: the div plus the title.
 *
 * All three compilers call this, so the markup cannot drift apart.
 */
export function alertOpenHtml(kind: string, title: string): string {
  const icon = ALERT_ICONS[kind] ?? ''
  return (
    '<div class="markdown-alert markdown-alert-' +
    kind +
    '">\n' +
    '<p class="markdown-alert-title">' +
    icon +
    escapeHtml(title) +
    '</p>\n'
  )
}

/** The closing of an alert container. */
export const ALERT_CLOSE_HTML = '</div>\n'
