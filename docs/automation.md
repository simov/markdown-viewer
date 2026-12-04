# Automated testing

Two harnesses drive **real browsers** against the **built** extension. They exist because
almost every failure mode of this extension is silent: a broken content script leaves the
page as plain text with **nothing** in the console, and a broken vendor patch only shows up
on one browser.

They are development scripts, not a test framework — each is a single Bun file with no
dependencies beyond the repo's own.

| Script | Browser | Driver | What it proves |
|---|---|---|---|
| `tools/smoke.ts` | Chrome | CDP over WebSocket | extension loads; options page renders; markdown → HTML; Prism (incl. non-core languages); MathJax (incl. `\mathbb` variant fonts, and that nothing is fetched from a CDN); mermaid; i18n; manifest path integrity |
| `tools/ff-bidi.ts` | Firefox | WebDriver BiDi | the same content pipeline on Firefox: injection, mermaid (8 diagrams, 4 of which use the ELK layout engine), MathJax typesetting, page actually becomes visible |

`tools/browsers.ts` locates the browser binaries (see `CHROME_PATH` / `FIREFOX_PATH` below).

## Prerequisites

- [Bun](https://bun.sh) and `bun install`
- **`bun run build all` first.** Both harnesses load `dist/<browser>/` — the packaged
  extension, not the sources. Running them against a stale `dist/` is the most common
  way to get a confusing result.
- Chrome 120+ (tested on 156) — **no** `--load-extension` flag needed, see below.
- Firefox 121+ (tested on 161) — MV3 background pages only start from 121.

## Running

```sh
bun run tools/smoke.ts chrome

# exercise a different UI language (default: the system locale)
MDV_SMOKE_LANG=zh-CN bun run tools/smoke.ts chrome

# default target: a public .md with 8 mermaid diagrams
bun run tools/ff-bidi.ts

# any .md URL(s)
bun run tools/ff-bidi.ts https://example.com/doc.md
```

Both exit with status 1 on failure and print one line per assertion.

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `CHROME_PATH` | smoke | Chrome binary (otherwise platform defaults, then `PATH`) |
| `FIREFOX_PATH` | ff-bidi | Firefox binary (same fallback chain) |
| `MDV_SMOKE_LANG` | smoke | passed to Chrome as `--lang=…` |
| `MDV_BIDI_PORT` | ff-bidi | BiDi port, default `9445` — change it if a stale Firefox still holds the port |
| `MDV_DROP_FILES` | ff-bidi | comma-separated injected files to remove from the **test copy** (bisecting) |
| `MDV_WRAP_FILE` | ff-bidi | wrap one file in `try/catch` and write the thrown error into the DOM |
| `MDV_BREAK_FILE` | ff-bidi | replace one file with `throw` (verifies failure isolation) |

`MDV_DROP_FILES` / `MDV_WRAP_FILE` / `MDV_BREAK_FILE` only patch the temp copy of `dist/`,
never the artifacts you ship.

## Gotchas worth knowing before writing your own harness

These cost us the most time; each one produces a **silent** failure.

1. **`executeScript({files: [...]})` in Firefox drops the rest of the array when one file
   throws** — and the call still resolves. One bad vendor file therefore kills
   `content/main.js`, and the page stays plain text with an empty console. Inject one file
   per call so a failure is isolated and can be named.
2. **A content script's `window` is the page's Xray window in Firefox**, not the sandbox
   global. `window.Math.max` is `undefined` while `globalThis.Math.max` is a function.
   Any library that writes to "the global" (GWT's `$wnd`, MathJax's `oi`) must be patched
   to use `globalThis` at build time, or it breaks on Firefox only.
3. **Firefox host permissions cannot express ports.** `http://localhost/*` does not match
   `http://localhost:8792/…`, and `http://host:port/*` is an invalid match pattern — both
   silently. Local HTTP targets are untestable on Firefox; use a real `http(s)` URL. That
   is why the default target is a public file rather than a local server.
4. **`file://` needs a user-granted permission** (Firefox: about:addons → Permissions →
   "Access local files on your computer"; Chrome: "Allow access to file URLs"). There is no
   way to grant it programmatically, so local files are not covered by automation.
5. **Chrome: `Extensions.setStorageItems` does not work** (it reports
   `No associated browser context`). Navigate the extension's own options page and call
   `chrome.storage.sync.set` from there instead.
6. **Chrome: do not identify the extension via CDP targets.** Chrome's built-in component
   extensions look exactly like ours (`service_worker.js` + internal namespaces). Use the id
   returned by `Extensions.loadUnpacked`.
7. **Firefox BiDi: you must `session.subscribe` to `log.entryAdded`,** otherwise no log
   event ever arrives and it looks like "Firefox produces no logs".
8. **Firefox BiDi: `moz-extension:` and `about:` cannot be navigated,** and a temporarily
   installed add-on does not appear in `extensions.json`. Anything that needs the extension's
   own pages has to be done from Chrome.
9. **Assert visibility, not just `innerHTML`.** The rendered container is
   `visibility: hidden` until the `scroll` feature reveals it. Reading innerHTML alone lets a
   fully white page pass as green — that happened here more than once.
10. **Fixed `sleep()` is a trap.** Poll for a condition and report how long it took;
    otherwise "rendering hasn't finished yet" is indistinguishable from "nothing was
    injected".

## Notes on the Firefox harness

- It copies `dist/firefox/` into a temp directory and patches **the copy**: host
  permissions for the target origin, mermaid/mathjax enabled by default, and the optional
  probes above. `dist/` is never modified.
- It kills only the Firefox process it spawned. If a previous run left one alive, pass
  `MDV_BIDI_PORT=<other port>`.
- The default target is the mermaid repository's `README.zh-CN.md` — 8 diagrams, 4 of which
  exercise the ELK layout engine (the ones that used to crash on Firefox).
  `tools/fixtures/mermaid-regression.md` is a self-contained alternative you can host
  yourself; it must be served as `text/markdown` (or `text/plain`) **on port 80/443**,
  because of point 3.

## Why not a generic browser-testing framework

Three things were needed, and driving the browsers directly gave all three:

1. install an **unpacked MV3 extension** from disk (Chrome: `Extensions.loadUnpacked`;
   Firefox: BiDi `webExtension.install`),
2. read the **content script's own** console output, which is not the page console,
3. evaluate script **inside the content-script realm**, because every interesting object
   (`mdv`, `MathJax`, `Prism`) lives there and not on the page.

The trade-off is that both files are bespoke: expect to edit them when Chrome or Firefox
changes their debugging protocols.
