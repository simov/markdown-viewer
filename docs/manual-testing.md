# Manual testing

Automation (`docs/automation.md`) covers the pipeline: does the extension load, does
markdown become HTML, do the compilers and the two heavy renderers produce output, is
the page actually visible. It cannot cover **permissions, OS integration, visual
result, and everything that depends on a real document**.

This is the checklist for that part. **Run it in Chrome and in Firefox separately** —
Chrome passing does not mean Firefox passes. Historically every serious defect in this
extension was Firefox-only.

Items marked **[regression]** are the ones a rewrite like this tends to break.

## Setup

```sh
bun install
bun run build all        # exit code 0; dist/ holds a half-finished build on failure
```

**Chrome (120+)**

1. `chrome://extensions` → enable *Developer mode*
2. *Load unpacked* → `dist/chrome`
3. Details → **Allow access to file URLs**

**Firefox (121+)**

1. `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on* → `dist/firefox/manifest.json`
2. A temporary add-on disappears when the browser restarts — reload it for every run
3. `about:addons` → Markdown Viewer → Permissions → **Access local files on your computer**

Step 3 is not optional. Firefox 153 split local file access into a separate,
**default-off** permission; without it the content script is never injected and the
extension looks completely dead on local files. Chrome has the same trap under a
different name.

**How to tell it is working**: the page's own console shows
`[markdown-viewer] rendered: …`. If it does not, the extension's own console (Firefox:
`about:debugging` → Inspect; Chrome: service worker → Inspect) will say why — every
early return in the background logs a line.

## Checklist

### Rendering

| # | Do | Expect |
|---|---|---|
| 1 | Open a local `README.md` | Rendered HTML in the selected theme, no raw markdown left |
| 2 | Open a file containing em dashes, Chinese text and emoji | Characters are correct (no mojibake). The source is decoded by the background, not by the browser |
| 3 | Open a file with a GFM table, a footnote, a task list and a GitHub Alert | All four render. Alerts are styled **only** in the `github` / `github-dark` themes (the styles come from `github-markdown-css`) |
| 4 | Open a file with mermaid `timeline`, `gantt` and `sequence` diagrams | All three draw. Switch the theme afterwards — diagrams are redrawn from the stored source, not lost |
| 5 | Open a file with `$…$` and `$$…$$` | Typeset by MathJax. Turn off the network: fonts come from the extension, so nothing changes |
| 6 | Drag a `.md` file onto the browser window | Renders |
| 7 | Double-click a `.md` file (OS association) | Renders |
| 8 | **[regression]** Quit the browser completely, then double-click a `.md` | Renders on the first try. This is the cold-start path: listeners must be registered before storage resolves |
| 9 | Open a file with an uppercase `.MD` extension | Renders |

### Origins

| # | Do | Expect |
|---|---|---|
| 10 | Add a remote origin in the options page, grant the host permission, open a `.md` on that site | Renders. Removing the origin revokes the permission; a failed revoke is reported instead of silently kept |
| 19 | **[regression]** After upgrading, open the options page and look at *Path Matching RegExp* | A regex you wrote yourself is **unchanged**. Only the built-in default gained the `(?i)` prefix |

### Options

| # | Do | Expect |
|---|---|---|
| 11 | Switch through all three compilers | Each renders the same document (they differ in available extensions, not in the basics) |
| 12 | Switch through all 35 themes | Each applies, including the five new ones (`basic`, `bolt`, `mvp`, `neat`, `classlesscss`) |
| 13 | Toggle the raw / HTML view | Tables are not broken by the `white-space` rules of the raw view |
| 14 | Upload a custom theme; then upload one larger than 8 KB | The small one applies. The large one produces an **explicit** error in both browsers (the Firefox quota message does not match Chrome's) |
| 15 | Enable autoreload, edit the file | The page reloads itself. No permission prompt appears (`webRequest` is gone) |
| 16 | Reload the extension (restart the background), then open a `.md` immediately | Renders. Nothing is cached across a background restart |

### Packaging and browser-specific paths

| # | Do | Expect |
|---|---|---|
| 17 | Validate the Firefox package (upload `markdown-viewer-firefox.zip` to AMO, or `web-ext lint --source-dir dist/firefox`) | No errors |
| 18 | **[regression]** Firefox, `github` theme: hover a heading | The anchor icon appears. The anchor regex must not depend on attribute order |
| 20 | mermaid with a `<br>` inside a multi-line label | The line break survives — this one needs an eye, no assertion can judge it |
| 21 | **[regression]** Code blocks: `js` (core language) and `python` (non-core) | Both highlighted. Non-core languages are injected into the isolated world by the background; when that path breaks it degrades to plain text **without any error** |
| 22 | A formula using a TeX extension, e.g. `\ce{H2O}` (`physics`, `mhchem`, …) | The extension loads and the formula typesets |

## Pass criteria

All 22 items pass in **both** browsers. A failure means: note what you saw, do not
patch it on the spot, and report it with the `[markdown-viewer]` lines from both
consoles.
