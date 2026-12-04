# Architecture

**English** | [简体中文](architecture.zh-CN.md)

Markdown Viewer renders a `.md` file in place of the browser's plain-text view. There is
no server and no background rendering: the background decides *whether* a page is
markdown, injects the content scripts, and serves the raw bytes; everything else happens
in the page's isolated world.

## 1. Layers

| Layer | Path | Runs in | Responsibility |
|---|---|---|---|
| background | `src/background/` | MV3 background (service worker on Chrome, event page on Firefox) | storage, detection, injection, source fetching, message routing |
| content | `src/content/` | the page's isolated world | compilers, rendering, features (prism / mermaid / mathjax / scroll / autoreload) |
| shared | `src/shared/` | both | pure logic: storage migrations, theme and compiler specs, ToC, anchors, decoding, origin matching, alerts |
| build | `build/` | Bun, at build time | seven steps, vendor patching, packaging |
| ui | `options/`, `popup/`, `_locales/` | extension pages | mithril views in plain JS — deliberately **not** TypeScript |
| tools | `tools/` | developer machine | two real-browser harnesses, see `docs/automation.md` |

Two rules keep this from turning into a ball of mud:

- **`shared/` is pure.** No `chrome.*`, no DOM, no module-level mutable state. Anything
  that needs either belongs in `background/` or `content/`.
- **`content/` never touches `chrome.storage` directly.** It asks the background over
  `runtime.sendMessage` and gets a snapshot back. There is exactly one owner of stored
  state.

## 2. Lifecycle of one page

```
tabs.onUpdated  (status: loading | complete)
  └─ background/detect.ts
       origin match  →  header / path detection  →  file:// permission check
       └─ background/inject.ts
            insertCSS (styles first, so nothing flashes unstyled)
            executeScript, ONE FILE PER CALL, in order
            └─ content/main.ts  boot()
                 sendMessage({message: 'boot'})   → background/source.ts fetches the bytes
                                                   (BOM → charset header → UTF-8)
                 compile                            mdv.compilers[state.compiler]
                 buildHtml(state)                   → state.html
                 mdv.state = state                  (after html, never before)
                 mount()                            mithril renders into #_html
                 applyFeatures()                    prism → mermaid → mathjax → scroll → autoreload
                 scroll.reveal()                    #_html: hidden → visible
```

`detect` runs on **both** `loading` and `complete`, because the two browsers differ:
Chrome's `injectImmediately` lands on the new document at `loading`, while Firefox has no
such thing and the same call at `loading` usually hits the *previous* document. The
`complete` pass is the one that actually works on Firefox.

## 3. Injection contract

`injectionFiles()` in `src/background/inject.ts` is the single source of truth for the
order:

| # | File | When |
|---|---|---|
| 1 | `/vendor/compiler-<name>.js` | the selected compiler only |
| 2 | `/vendor/mithril.min.js` | always |
| 3 | `/vendor/prism.min.js` | `content.syntax` |
| 4 | `/vendor/mermaid.min.js` + `/vendor/panzoom.min.js` | `content.mermaid` |
| 5 | `/content/mathjax.js` + `/vendor/mathjax/tex-mml-chtml.js` | `content.mathjax` (config **before** the library) |
| 6 | `/content/main.js` | always, last |

Three non-obvious properties, each of which was a bug before it was a rule:

**One file per `executeScript` call.** Firefox drops **the rest of the array** when one
file throws, and the call still resolves. `main.js` is last, so a single bad vendor file
made the whole extension a no-op with an empty console. Now a broken file only disables
its own feature, and the background names it in the log.

**No `injectImmediately`.** Chrome documents it as not preserving order. With one call
per file, order can only come from `await`; the flag bought a few milliseconds and cost
the contract.

**Serial dedup per tab.** Eight sequential round-trips take long enough that the
`complete` probe can run before `main.js` has executed, which injected the whole list a
second time — resetting Prism (losing dynamically injected languages) and re-running
`content/mathjax.js` ("MathJax is already loaded"). `Injector` keeps one in-flight
promise per tab; `reset(tabId)` is called when a **new document** starts, and only then.

## 4. The `mdv` namespace

`globalThis.mdv` is the only cross-bundle mutable state (`src/content/namespace.ts`):

```ts
mdv.compilers[name]   // registered by the compiler bundles
mdv.features[name]    // registered by the feature modules
mdv.state             // the current document state (markdown, html, toc, settings)
mdv.boot              // in-flight boot promise  — cross-injection dedup
mdv.listening         // message listener attached — cross-injection dedup
```

The last two **must** live on the namespace, not in module scope: every
`executeScript` re-evaluates the whole bundle, so module-level variables are reset on
each injection. A second boot would remount and blank the page.

`ensureNamespace()` fills in missing keys instead of only creating the object, because a
compiler bundle may create the namespace before `main.js` arrives.

## 5. Build-time patches

Some third-party bundles assume "the global object is `window`", which is false in a
content script (in Firefox `window` is the page's Xray window). Four literals are
rewritten at build time, all through `applyPatch`, which **fails the build when the
pattern is not found**:

| Bundle | Rewrite | Why |
|---|---|---|
| `mermaid.min.js` | `Function("return this")` → `globalThis` | the extension CSP forbids `Function()` |
| `mermaid.min.js` | GWT's `$wnd` → `globalThis` | `window.Math.max` is `undefined` under Xray |
| `mermaid.min.js` | guard on lodash's `self` branch | same Xray problem, defensive |
| `tex-mml-chtml.js` | MathJax's global `oi` → `globalThis` | config and API would land on two different objects → `MathJax.loader.checkVersion is not a function` |

Upgrading any of these libraries **will** break the build. That is intentional: the
failure mode is Firefox-only and no other test catches it.

## 6. Message protocol

`src/background/messages.ts` is the only router. Content → background: `boot`, `source`,
`prism`, `mathjax.inject`. UI → background: `popup`, `popup.*`, `options.*`, `origin.*`,
`custom.*`. Every handler awaits `storage.init()` before reading state, because the
listeners are registered synchronously while `storage.sync.get()` is still pending.

## 7. Timeouts, and why the page is revealed by a safety valve

| Guard | Value | Protects against |
|---|---|---|
| boot message | 5 s × 3 attempts | a background that never answers (event page recycled, fetch stuck) |
| per feature | 10 s | a feature that never settles |
| MathJax typeset | 2 s | `typesetPromise` that never resolves (known, both browsers) |
| reveal safety valve | 700 ms | the whole chain being slower than the user's patience |

`#_html` is `visibility: hidden` in CSS; only `scroll.reveal()` makes it visible, and
`scroll` runs **after** the rendering features. So a feature that *hangs* — as opposed to
throwing — produces a white page with nothing in the console. That is why the chain has
timeouts and why `main.ts` reveals the page on its own after 700 ms: the content is
already in the DOM at that point, and late diagrams only fill in.

## 8. Where to add things

| Adding | Touch |
|---|---|
| a feature | `src/content/features/<name>.ts`, register in `namespace`, add to `FEATURE_ORDER` |
| a compiler | `src/content/compilers/<name>.ts` + `compilerSpecs` + a vendor bundle + `injectionFiles` |
| a content option | `content` defaults in `storage.ts` + `injectionFiles` + popup switch + i18n |
| a theme | `src/shared/theme-specs.ts` + the `themes` build step |
| a message | a `case` in `messages.ts` + a test in `tests/background/messages.test.ts` |
| any UI string | `_locales/en` **and** `_locales/zh_CN` — the build fails otherwise |

## 9. Invariants

Break one of these and the failure is silent:

1. `state.html` is assigned **before** `mdv.state = state` — otherwise `view()` sees a
   state without `html`, returns `[]`, and mithril blanks the page.
2. Cross-injection state lives on `globalThis.mdv`, never in module scope.
3. One file per `executeScript`; the order in `injectionFiles()` is the contract.
4. A vendor patch that matches nothing fails the build.
5. `reveal()` is the only thing that makes the page visible — and the 700 ms valve is the
   only thing that keeps a hanging feature from producing a white page.
6. `shared/` stays free of `chrome.*` and DOM.
7. Both `messages.json` files have the same keys.
