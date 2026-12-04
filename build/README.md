# Build

**English** | [简体中文](README.zh-CN.md)

The whole extension is built by a single **Bun** pipeline. The entry point is
`build/build.ts`.

The old npm pipeline (`build/*/build.sh` + `build/*/package.json` + `build/package.sh`,
one `npm ci` per directory, bundled with rollup / terser / node-sass / csso-cli) is
gone. There is one dependency list and one command now.

## Requirements

- **Bun >= 1.4** (`bun --version`)
- **git** — the `themes` step clones the cleanrmd theme sources from GitHub

Node, npm, rollup, webpack, terser, node-sass, csso-cli and a system `zip` are **not**
needed. Archiving is done by `build/lib/zip.ts`: it prefers `7za` (found with
`Bun.which('7za')`) and falls back to `fflate` — and it **warns** when it falls back,
rather than silently producing a different archive.

## Dependencies

```bash
bun install
```

Every dependency lives in the **root `package.json`** and is pinned to an **exact
version** (no `^`, no `~`). A dependency that is not listed there makes the build
fail — it is never installed on the fly.

## Building

```bash
bun run build chrome    # Chrome only
bun run build firefox   # Firefox only
bun run build all       # both
```

Only `chrome`, `firefox` and `all` are accepted; anything else exits with status 1.

### Steps

`build/build.ts` runs seven steps in a fixed order. **Any failing step fails the whole
build** (non-zero exit code).

The build wipes the previous output at the start, so nothing from an earlier run can
pose as the current one. A build that fails **halfway** still leaves the artifacts of
the steps that already ran in `dist/<browser>/` (only the archive is caught by the
`REQUIRED` check), so **never install a directory that came out of a failed build** —
the exit code is the only thing you can trust.

| Step | What it does | Output (all under `dist/<browser>/` except `package`) |
|---|---|---|
| `vendor` | copies third-party bundles and patches them | `vendor/` |
| `manifest` | validates `manifest.<browser>.json`, copies it in | `manifest.json` |
| `themes` | fetches the cleanrmd theme sources, minifies and patches them | `themes/*.css` |
| `content` | bundles the content scripts, copies static assets | `content/` |
| `background` | bundles the MV3 background | `background/index.js` |
| `ui` | compiles MDC (dart-sass → lightningcss) | `vendor/mdc.min.css`, `vendor/mdc.min.js` |
| `package` | copies static assets, writes the archive | `markdown-viewer-<browser>.zip` |

### Patching: a miss is a build failure

Third-party artifacts have to be rewritten at build time. Every rewrite goes through
`applyPatch` / `applyPatchAll` in `build/lib/patch.ts`: **if the pattern is not found
the build throws**.

The old pipeline used `String.prototype.replace`, so an upstream change turned a patch
into a silent no-op and left a half-patched file behind that nobody could notice.
Now an unpatched artifact cannot be shipped — it fails loudly instead.

Four patches are applied to the vendor bundles today; each one fixes something that
breaks **only** in a browser extension:

| Artifact | Patch | Why |
|---|---|---|
| `mermaid.min.js` | `Function("return this")` → `(() => globalThis)` | the extension CSP forbids the `Function()` constructor |
| `mermaid.min.js` | GWT's `$wnd` → `globalThis` | in a Firefox content script `window` is the page's Xray window, so `window.Math.max` is `undefined` |
| `mermaid.min.js` | a guard on lodash's `self` branch | same Xray problem, defensive |
| `tex-mml-chtml.js` | MathJax's global object `oi` → `globalThis` | same Xray problem: the config and the API would end up on two different objects |

Upgrading one of those libraries **will** break the build. That is intentional: the
literal has to be re-checked by hand, because the failure mode is Firefox-only and no
other test would catch it.

## Output

| Thing | Where |
|---|---|
| An unpacked extension you can load | `dist/<browser>/` |
| The archive | `markdown-viewer-<browser>.zip` in the repository root |
| The previous run | wiped at the start of every build (`dist/<browser>/` and the root archive) |

Loading it: `chrome://extensions` → enable *Developer mode* → *Load unpacked* → pick
`dist/chrome/`.

`dist/` and `*.zip` are git-ignored build output. Do not commit them, do not edit them
by hand.

## Tests and type checking

```bash
bun test              # all tests
bun run typecheck     # tsc --noEmit
```

Tests live in `tests/`, in seven groups: `background/`, `build/`, `compilers/`,
`content/`, `renderers/`, `shared/` and `ui/`. They need neither a DOM nor the `chrome`
API — where the API is needed, `tests/background/fake-chrome.ts` provides a fake.

## End-to-end smoke tests (optional)

```bash
bun run build all          # build first — both harnesses load dist/<browser>/
bun run tools/smoke.ts chrome
bun run tools/ff-bidi.ts   # real Firefox, via WebDriver BiDi
```

`tools/` holds **standalone development scripts**: they install the built extension
into a real browser, open a real `.md` and check that it actually renders. They are
**not** part of the extension and **not** test files; neither the build nor `bun test`
touches them, and they do not replace manual testing.

Why they exist, how to run them and the pitfalls are documented in
[`docs/automation.md`](../docs/automation.md); what still needs a human is in
[`docs/manual-testing.md`](../docs/manual-testing.md).

## Directory

```
build/
├── build.ts      entry point: bun run build chrome|firefox|all
├── lib/          build-time helpers (assert, bundle, i18n, patch, paths, zip)
├── steps/        the seven build steps
└── README.md     this file
```
