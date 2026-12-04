/**
 * Extract the table of contents from compiled HTML. Pure function.
 *
 * Ported from the `toc` closure in the old `content/index.js`.
 */

/**
 * The id of the footnote label heading.
 *
 * marked-footnote and remark-gfm's GFM footnotes **use the same id** (measured), and that
 * heading only exists for screen readers ("for screen readers only") — it is not a
 * section of the document, so it must not show up in the table of contents.
 */
const FOOTNOTE_LABEL_ID = 'footnote-label'

export function renderToc(html: string): string {
  // **Attribute order does not matter**: the whole opening tag is matched and the id is
  // taken out of the attribute string.
  //
  // The old regexp required ` id="..."` to follow `<hN ` immediately, which made the three
  // compilers behave differently:
  // - marked: `<h2 id="footnote-label" class="sr-only">` — the non-greedy id match ran to
  //   the end of the class attribute, so the id became
  //   `footnote-label" class="sr-only` (the class leaked into the id) and the ToC entry's
  //   href was broken as well;
  // - remark: `<h2 class="sr-only" id="footnote-label">` — class first, so nothing matched.
  //
  // Matching the whole opening tag and then reading the id out of the attribute string
  // makes the attribute order irrelevant.
  // The regexp has the `g` flag and must be created on every call, otherwise `lastIndex`
  // leaks between calls.
  const regex = /<h([1-6])([^>]*)>(.*?)<\/h[1-6]>/gs

  let toc = ''
  let match: RegExpExecArray | null

  while ((match = regex.exec(html)) !== null) {
    const level = Number(match[1])
    // The id must be preceded by whitespace or the start of the attribute string —
    // otherwise `data-id="x"` would be picked up as the id.
    const id = /(?:^|\s)id="([^"]*)"/.exec(match[2])?.[1]
    // A heading without an id cannot be linked to, so it does not go into the ToC.
    if (id === undefined) continue
    // The footnote label is not a section.
    if (id === FOOTNOTE_LABEL_ID) continue
    // Only the text of a link inside the heading is kept.
    const title = match[3].replace(/<a[^>]+>/g, '').replace(/<\/a>/g, '')

    toc +=
      '<div class="_ul">'.repeat(level) +
      '<a href="#' + id + '">' + title + '</a>' +
      '</div>'.repeat(level)
  }

  return toc
}
