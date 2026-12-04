/**
 * Add an anchor link to every heading. Pure function.
 *
 * Ported from the anchors closure in the old `content/index.js`.
 *
 * The regexp requires the id to come **immediately after** `<hN `, which is why the
 * markdown-it-anchor configuration sets `tabIndex: false` (see
 * `src/content/compilers/markdown-it.ts`): one extra attribute and the id is not
 * captured, so no anchor is generated.
 */

export function addAnchors(html: string): string {
  return html.replace(/(<h[1-6] id="(.*?)">)/g, (header, _, id) =>
    header +
    '<a class="anchor" name="' + id + '" href="#' + id + '">' +
    '<span class="octicon octicon-link"></span></a>'
  )
}
