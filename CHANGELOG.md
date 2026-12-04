
# Change Log

## v6.0.0 - 2026-12-03

### Fixed

- Firefox MV3: the background no longer runs as a Chrome-style service worker.
  Firefox never started it, so nothing was detected and markdown pages showed
  raw text. The background is now an ES module background page
  (`background.scripts` + `type: "module"`), and Chrome keeps its own
  manifest (`background.service_worker` + `type: "module"`).
- Chrome cold start: the background registered its tab and message listeners
  before `chrome.storage.sync.get()` had resolved, so a freshly started
  service worker threw on `state.origins` being undefined and never detected
  the page. The listeners are now registered synchronously and every handler
  waits for the storage to be ready. This is the regression behind "it only
  fails when the browser was completely closed".
- marked compiler: rewritten for marked 18 (`new Marked()` instead of the
  removed `marked.marked()`). The marked compiler has been broken since
  September 2023 - this is the first version that actually renders.
- UTF-8 decoding: the markdown source is now fetched by the background and
  decoded from the bytes (BOM first, then the `charset` parameter of the
  `content-type` header, UTF-8 as the fallback) instead of being read out of
  the DOM with `innerText`, which left the encoding to the browser's guess.
  Em-dashes and other non-ASCII characters came out as mojibake.
- Files that do not start with a `<pre>` element (a document that begins with
  HTML or an HTML comment) crashed the injection probe, so nothing was
  rendered at all.
- Custom themes larger than 8 KB now report an explicit error in Firefox as
  well as in Chrome. The quota error message on Firefox did not match the
  hard-coded pattern, so the background never replied and the upload failed
  silently.
- Removing an origin now checks what `chrome.permissions.remove` returned and
  tells the user when the host permission could not be revoked.
- The raw markdown view no longer breaks the layout of tables - the
  `white-space` rules of the theme and of the raw view fought each other.
- The extension no longer overwrites the `html` and `body` styles of the page
  it renders into. The `html, body { … !important }` rule is gone and the
  body margin is only reset while the extension is actually rendering.
- Mermaid diagrams are redrawn from the diagram source kept in `data-source`,
  so switching the theme redraws them instead of leaving the previous SVG in
  place.
- Prism languages are loaded from the extension package instead of a CDN, and
  `raku` is now an alias of `perl` (Prism ships no `raku` component).
- The settings migration repairs the selected compiler when it names one of
  the removed compilers (`commonmark`, `remarkable`, `showdown`). The options
  of those compilers were deleted, but the compiler name was left behind - so
  the page kept showing the raw markdown after the upgrade instead of being
  rendered. It now falls back to `markdown-it`.

### Added

- GitHub Alerts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`,
  `> [!CAUTION]`) for all three compilers. They are only styled in the
  `github` and `github-dark` themes, because the styles come from
  `github-markdown-css`.
- Five new themes from cleanrmd v0.2.0: `basic`, `bolt`, `mvp`, `neat` and
  `classlesscss` - 35 themes in total now.
- The popup and the options page are localized (`_locales/en` + `_locales/zh_CN`,
  71 messages each). The language follows the browser UI language - `chrome.i18n`
  has no runtime switching, so there is no language picker. The extension name and
  description in both manifests now go through `__MSG_`, and `default_locale` is
  `en`. Adding a message requires both files: the build fails and names the missing
  key otherwise.
- `docs/automation.md` (the two browser harnesses) and `docs/manual-testing.md`
  (what still needs a human) are part of the repository now.

### Changed

- The default path matching regular expression is now case-insensitive
  (`(?i)`), so `.MD` files are detected. A regular expression that you wrote
  yourself is never touched - only the built-in default is replaced.
- Footnotes are on by default for markdown-it and marked. remark has always
  had them through GFM. An option you have set yourself is never overwritten.
- `cjk`, `tasklists` and `attrs` are on by default for markdown-it. `cjk` removes
  the space that a hard-wrapped CJK paragraph used to get (a newline inside a
  paragraph renders as a space), `tasklists` matches GitHub, and `attrs` now runs
  with an attribute whitelist (`id`, `class`, `style`, `title`, `width`, `height`,
  `align`) instead of the plugin's default of allowing every attribute - the
  plugin's own README demonstrates `onclick=alert('hello')`, and this extension
  opens documents it did not write.
  These three only affect **new installs** and the **Defaults** button; an existing
  profile keeps its values. See [MIGRATION.md](MIGRATION.md) for why there is no
  migration.
- Every content option except `autoreload` is on by default now: `emoji`, `mathjax`,
  `mermaid`, `syntax` and `toc`. They are additive - a document that does not use
  them renders exactly as before - so a page looks complete without having to find
  six switches first. `autoreload` stays off: it polls the source once per second
  for as long as the tab is open, which is a continuous cost with no visible benefit
  on a page nobody is editing. Only **new installs** and the **Defaults** button are
  affected.
- The `webRequest` optional permission is gone. Auto reload is plain polling
  now and no longer asks for a permission at runtime.
- MathJax font variants (`\mathbb`, `\mathcal`, `\hat`, ...) are served from
  the extension package now (40 files, 632 KB uncompressed, +37 KB in the
  packaged zip). They used to be fetched from jsDelivr, which the extension
  CSP blocked - so those formulas could not be typeset at all.
- The compiler runs in the content script now and only the selected compiler
  is loaded.
- The dead compilers `commonmark`, `remarkable` and `showdown` are removed.
- Material Components (MDC): the switch now uses the MD3 design - a pill with a
  handle and a check / minus icon instead of the old knob - and the switch
  label in the popup is 232 px wide instead of 276 px, to make room for the
  wider switch.
- The build pipeline is a single Bun + TypeScript build
  (`bun run build chrome|firefox|all`). The per-library npm pipelines,
  rollup, terser and node-sass are gone.
- The source tree was reorganized to match: `background/*.js` -> `src/background/`,
  `content/*.js` -> `src/content/`, shared pure logic -> `src/shared/`, and
  `build/` is a TypeScript program instead of a set of shell scripts. Nothing is
  written to the repository root any more - the build only writes `dist/<browser>/`
  and `.cache/`, which are both git-ignored.
- Minimum browser versions: Chrome 120 or newer, Firefox 121 or newer.
  Firefox before 121 does not start an MV3 background page at all, so the
  Firefox manifest now declares `strict_min_version: 121.0` (it was 110.0).
  The Chrome manifest now declares `minimum_chrome_version: 120` as well, so
  the version floor is enforced by the browser instead of only being written
  down here. 120 is the real floor: `optional_host_permissions` is a Chrome
  120 feature.
- A newly added origin now uses your **top level** path matching regular
  expression as its template - the same value the options page shows in the
  "Path Matching RegExp" field of the new entry. It used to store the built-in
  default instead, so the field and the stored value only agreed again after
  you edited that field yourself.

### Dependencies

- mermaid 10.8.0 -> 12.4.0. `mermaid.init()` is gone; `mermaid.run()` is used now.
- mathjax 3.2.2 -> 4.1.3. The fonts are bundled with the extension (see above).
- marked 12.0.1 -> 18.4.0, with the plugins moved along
  (`marked-gfm-heading-id` 3.1.3 -> 4.1.4, `marked-linkify-it` 3.1.9 -> 4.0.2,
  `marked-smartypants` 1.1.6 -> 1.1.12) and `marked-footnote` added.
- markdown-it 13.0.1 -> 15.0.3, with the plugin set moved along
  (`markdown-it-anchor` 8.6.7 -> 10.1.0, `markdown-it-footnote` 3.0.3 -> 4.0.0
  and the rest of the `markdown-it-*` plugins).
- remark stays on 15.0.1; `remark-gfm` 4.0.0 -> 4.0.1 and `remark-alerts`
  0.0.1 was added. `remark-html` stays on 16.0.1 - its `sanitize` option is
  unchanged (see Notes).
- prismjs 1.29.0 -> 1.30.0.
- mithril 1.1.7 -> 2.3.8.
- bootstrap 5.3.3 -> 5.3.9.
- github-markdown-css 5.5.1 -> 5.9.0 - this is where the GitHub Alerts
  styles come from.
- @material/* (MDC Web) 0.37.x -> 14.0.0 (the switch was on 0.36.1).
- @panzoom/panzoom 4.5.1 -> 4.6.2.

### Notes

- Upgrading from 5.3: see [MIGRATION.md](MIGRATION.md). It covers the browser
  version floor, what the storage migration rewrites, what it deliberately does
  not touch, and the one thing that breaks if you downgrade again.
- The `sanitize` option of remark is unchanged and still works
  (`remark-html` 16 supports it, `false` lets raw HTML through). It does not
  behave the same as in the other two compilers though: with `sanitize`
  enabled, the sanitizer strips the `class` attributes, so remark's GitHub
  Alerts lose their `markdown-alert` classes and are rendered as an unstyled
  box. markdown-it and marked have no `sanitize` option and are not affected.
  The semantics of `sanitize` were deliberately not changed.
- The extension is not completely offline. Emoji shortnames are still
  converted into EmojiOne images loaded from
  `https://cdn.jsdelivr.net/emojione/assets` - that is unchanged from the
  previous version. MathJax is the only feature that is fully local, and only
  while the emoji feature is off.
- The settings migration is now idempotent and no longer throws on very old
  configurations. It used to run again on every storage change and to add
  back a `csp` key that nothing reads, and an origin entry that still held a
  regular expression as a string (pre v3.5) used to crash the background.
- Known issues that are **not** fixed in this release:
  - The fonts of the `latex` theme are not bundled. `latex.css` refers to
    `./fonts/*`, which 404s, and the browser falls back to the system fonts.
    This is pre-existing - bundling them would add 1.3 - 2.4 MB to the
    package, which is a product decision, not a build decision.
  - Heading anchors no longer carry `tabindex="-1"`. The old regular
    expression captured `hello" tabindex="-1` as the id and only produced a
    correct `href` by accident of HTML attribute parsing. The clean output is
    worth more.
  - A stored `theme` of `null` still crashes the settings migration. That
    needs a corrupted `chrome.storage.sync`, and the behaviour is identical
    to the previous version.

### Upstream issues

- fixed: #321, #304 (Firefox), #288, #319 (cold start), #293, #275 (UTF-8),
  #317 (raw view), #287 (remove origin), #300 (8 KB custom theme),
  #270, #299, #260 (mermaid), #282 (mathjax 4), #271 (raku), #250 (GitHub
  Alerts), #258 (footnotes), #209, #267, #247 (documents starting with HTML),
  #245 (`.MD`), #242 (paths with spaces), #286 (page styles)
- still open: #240, #235, #262, #284 - the behaviour after the upgrades needs
  to be confirmed on a real document, they were not changed on purpose

## v5.3 - 2024-04-30
- custom theme support
- syntax highlighted raw markdown view
- pan, zoom and resize mermaid diagrams
- improved settings page
- fix frontmatter being stripped in raw markdown view
- fix anchor icon missing on origins with strict csp
- fix emoji rendered in prism code blocks
- update mermaid from v10.4.0 to v10.8.0
- update marked from v9.0.3 to v12.0.1

## v5.2 - 2023-09-26
- add markdown-it as default compiler
- add support for markdown extended syntax
- fix auto scroll on very large pages
- fix detect wildcard subdomains in origin
- fix allow port in origin
- theme fixes
- new default icon with an overlay
- update mermaid from v9.4.0 to v10.4.0
- update marked from v4 to v9

## v5.1 - 2023-03-14
- new advanced options page for managing the enabled origins
- each enabled origin now can have its own header and path detection setup
- the header detection now includes the text/plain content type
- header and path detection are now being applied together instead of one or the other
- on hard reload automatically scroll to hash fragment or last known position
- add missing tex/latex extensions for mathjax
- strip yaml/toml frontmatter and use the title variable to set the page title
- add favicon to markdown content pages
- dark mode for the popup and the options page
- bundle all prism languages and load them on demand
- fix emoji regex to exclude html tags and code blocks
- fix toc regex picking up header links
- fix default github theme to be always light
- print style fixes and other theme fixes
- update marked from v4.1.1 to v4.2.5
- update mermaid from v9.2.2 to v9.4.0
- update github theme from v5.1.0 to v5.2.0

## v5.0 - 2022-12-05
- migrate to manifest v3
- update mathjax from v2 to v3
- update mermaid from v8 to v9
- update marked from v1 to v4
- update remark from v13 to v14
- update prism syntax support
- add 30 new themes + update github themes
- add dark theme support for prism and mermaid
- add content width option
- update table of content styles to match theme
- expose syntax highlighting option
- add hot autoreloading
- add light icon option for dark browser theme
- disabling CSP is no longer possible
- customizing the page encoding is no longer possible

## v4.0 - 2020-12-24
- add mermaid diagrams support
- fix autoscroll in Chrome 87
- update marked, remark and prism
- update github theme
- initial Edge release

## v3.9 - 2020-02-23
- fix autoreload for file urls in Chrome 80

## v3.8 - 2020-01-05
- remember ToC scroll position

## v3.7 - 2019-09-01
- fixed incompatibility issue with other extensions
- fix file:// URLs on 'Block third-party cookies' enabled
- update marked, remark and prism
- update github theme

## v3.6 - 2018-07-07
- add autoreload content option
- improve origin detection
- show refresh button only on origins that need refreshing

## v3.5 - 2018-04-16
- add csp option for each origin individually
- add encoding option for each origin individually
- improve content-type header detection for Firefox

## v3.4 - 2018-01-12
- Firefox fixes

## v3.3 - 2017-11-22
- patch content-type header in Firefox

## v3.2 - 2017-10-30
- add mathjax support
- migrate the UI to Material Components (MDC)
- update remark compiler
- update github theme
- initial Firefox release

## v3.1 - 2017-04-28
- add content-type header detection
- add allow all origins button

## v3.0 - 2017-04-17
- improve scroll logic
- migrate to browser action
- add emoji support

## v2.9 - 2017-04-01
- add remark compiler

## v2.8 - 2017-03-29
- update compiler options tab

## v2.7 - 2017-03-12
- update github theme

## v2.6 - 2017-01-26
- add table of content (ToC)
- add content options tab
- expose remember scroll position as option
- update default path matching regex
- update github-dark theme

## v2.5 - 2017-01-23
- store scroll position for each path individually
- add tabs to the extension popup

## v2.4 - 2017-01-02
- load file urls dynamically
- fix anchor links

## v2.3 - 2016-10-30
- migrate to optional permissions
- render based on manually allowed remote origins
- add advanced options page to manage origins
- overhaul the UI using Material Design (MDL)

## v2.2 - 2016-09-25
- improve rendering time
- update github theme

## v2.1 - 2016-09-13
- add getcomposer.org to the list of excluded domains

## v2.0 - 2016-07-02
- migrate the content script logic to mithril
- update themes

## v1.8 - 2016-01-01
- update marked
- update github theme

## v1.7 - 2015-07-17
- exclude bitbucket.org and gitlab.com from .md matching
- match urls ending with anchor when showing the page action button

## v1.6 - 2015-04-21
- update github theme
- update prism

## v1.5 - 2014-10-19
- update github theme

## v1.4 - 2014-08-20
- update github theme

## v1.3 - 2014-07-31
- fix scroll position on remote origins

## v1.2 - 2014-07-26
- remember scroll position

## v1.1 - 2014-04-21
- css theme fix

## v1.0 - 2014-04-09
- render using marked compiler
- raw markdown / rendered html toggle button
- themes including a github one
- compiler options
- initial Chrome release
