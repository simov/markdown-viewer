/**
 * The content step: bundle the content scripts (IIFE) and copy their static assets.
 *
 * Output (all under `dist/<browser>/content/`):
 *
 * | Artifact | Source |
 * |---|---|
 * | `main.js` | `src/content/main.ts` (IIFE) |
 * | `mathjax.js` | `src/content/features/mathjax.ts` (IIFE, **separate**) |
 * | `index.css` | `src/content/index.css` |
 * | `themes.css` | `src/content/themes.css` |
 * | `anchor.svg` | `src/content/assets/anchor.svg` |
 *
 * ## Why mathjax has to be a separate bundle
 *
 * MathJax 4 reads `MathJax.config` **once, when the script is evaluated**; changing the
 * global afterwards has no effect. The configuration has to run **before** the vendor
 * script — the injection order is `/content/mathjax.js` →
 * `/vendor/mathjax/tex-mml-chtml.js` → `/content/main.js`. So `main.ts` does not import the
 * mathjax module (spec §6.4 / Task 7 R5).
 *
 * ## Artifact liveness assertion
 *
 * After bundling, the artifact is **really evaluated** in a minimal sandbox and checked for
 * the expected globals. "The file exists" cannot catch a dead bundle — such an artifact
 * loads, reports nothing, and does nothing (see the top of `build/lib/bundle.ts`).
 *
 * ## Injection-chain self-check
 *
 * Besides main.js's own liveness assertion, an **injection-chain self-check** runs here: the
 * three compiler bundles and main.js are evaluated together in a sandbox, and each compiler
 * is asserted to have registered its own name on `globalThis.mdv.compilers` (see
 * `assertInjectionChain`).
 */
import {copyFile, mkdir} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {assertExists, assertNotEmpty} from '../lib/assert'
import {assertBundleAlive, bundleScript} from '../lib/bundle'
import {paths} from '../lib/paths'

/**
 * The minimal globals the content script needs when evaluated in a sandbox.
 *
 * At module top level `main.js` only does two things: create the namespace and attach
 * `render` / `update`. The real startup (sending the boot message) only happens once it has
 * confirmed it is inside an extension — the sandbox has no chrome, so it must not send
 * anything.
 *
 * `console` is provided so any error during evaluation can be printed instead of becoming a
 * dead end of "evaluating main.js threw".
 */
const MAIN_STUBS: Record<string, unknown> = {
  console: {log() {}, warn() {}, error() {}},
}

/**
 * A compiler bundle — used as the "preload" for main.js's liveness assertion.
 *
 * The assertion covers the contract of **both bundles together**: the compiler bundle first
 * creates `globalThis.mdv` and registers itself, main.js arrives afterwards and
 * `ensureNamespace()` may only fill in keys, never wipe out `compilers`. Asserting main.js
 * alone would pass with an empty `mdv.compilers`, so a broken contract would go unnoticed.
 */
const COMPILER_PRELOAD = 'compiler-markdown-it.js'

/**
 * The names of the three compiler bundles — the injection-chain self-check asserts
 * **each one** registered itself.
 */
const COMPILER_NAMES = ['markdown-it', 'marked', 'remark'] as const

/**
 * The minimal globals the injection-chain self-check needs.
 *
 * - `console`: errors during evaluation must be printable instead of a dead end;
 * - `document`: only remark needs it — remark-html's dependency chain (entity decoding)
 *   calls `document.createElement` at module top level.
 */
const INJECTION_STUBS: Record<string, unknown> = {
  console: {log() {}, warn() {}, error() {}},
  document: {createElement: () => ({innerHTML: '', textContent: ''})},
}

/**
 * The injection-chain self-check (spec §6.13).
 *
 * Loads `content/main.js` and the three `compiler-*.js` into a **minimal sandbox** and
 * **really evaluates** them to confirm:
 *
 * - the three compiler bundles evaluate without throwing and each registered its
 *   **corresponding name** on `globalThis.mdv.compilers`;
 * - `content/main.js` evaluates without throwing and attached `render` / `update`.
 *
 * Any failure fails the build — the point is to catch "the bundle crashes as soon as it
 * loads" during the build, not after it is installed in a browser.
 *
 * ## Why it asserts **specific key names**
 *
 * Asserting that `mdv` exists is not enough: an empty `mdv.compilers` passes as well, so a
 * broken contract goes unnoticed. Each of the three compilers is therefore asserted for its
 * own key.
 *
 * Asserting them one by one has a second benefit: the failure message names **which**
 * compiler failed to register (`injection self-check: compiler marked: …`) instead of a
 * blanket "the self-check failed".
 */
export function assertInjectionChain(contentDir: string, vendorDir: string): void {
  // The three compiler bundles: each registers its own name.
  for (const name of COMPILER_NAMES) {
    assertBundleAlive(
      [{path: join(vendorDir, `compiler-${name}.js`), label: `compiler ${name} bundle`}],
      {
        probe: `globalThis.mdv && globalThis.mdv.compilers && globalThis.mdv.compilers[${JSON.stringify(name)}]`,
        expect: `\`mdv.compilers[${JSON.stringify(name)}]\``,
        stubs: INJECTION_STUBS,
      },
      `injection self-check: compiler ${name}`,
    )
  }

  // The content entry: evaluated **together with** the three compiler bundles (the real
  // injection order) to confirm it does not throw and did not wipe out the `mdv.compilers`
  // the compilers registered.
  assertBundleAlive(
    [
      {path: join(vendorDir, `compiler-${COMPILER_NAMES[0]}.js`), label: 'compiler markdown-it bundle'},
      {path: join(vendorDir, `compiler-${COMPILER_NAMES[1]}.js`), label: 'compiler marked bundle'},
      {path: join(vendorDir, `compiler-${COMPILER_NAMES[2]}.js`), label: 'compiler remark bundle'},
      {path: join(contentDir, 'main.js'), label: 'content main bundle'},
    ],
    {
      probe:
        'globalThis.mdv && ' +
        'globalThis.mdv.compilers && globalThis.mdv.compilers["markdown-it"] && ' +
        'globalThis.mdv.compilers["marked"] && globalThis.mdv.compilers["remark"] && ' +
        'typeof globalThis.mdv.render === "function" && typeof globalThis.mdv.update === "function"',
      expect:
        '`mdv.compilers` to hold `markdown-it`, `marked` and `remark`, and `mdv.render` / `mdv.update` to be set',
      stubs: INJECTION_STUBS,
    },
    'injection self-check: content main',
  )
}

export async function buildContent(browser: 'chrome' | 'firefox'): Promise<void> {
  const contentDir = resolve(paths.dist, browser, 'content')
  const vendorDir = resolve(paths.dist, browser, 'vendor')
  await mkdir(contentDir, {recursive: true})

  // ---- main.js -------------------------------------------------------
  const mainSource = resolve(paths.src, 'content', 'main.ts')
  const mainOut = join(contentDir, 'main.js')
  await bundleScript(
    mainSource,
    mainOut,
    'content main',
    {
      probe:
        'typeof mdv !== "undefined" && mdv && mdv.compilers && ' +
        'mdv.compilers["markdown-it"] && mdv.features && ' +
        'typeof mdv.render === "function" && typeof mdv.update === "function"',
      expect:
        '`mdv` with `compilers`, `features`, `render` and `update`',
      stubs: MAIN_STUBS,
    },
    [
      {
        path: join(vendorDir, COMPILER_PRELOAD),
        label: 'compiler markdown-it bundle',
      },
    ],
  )
  assertNotEmpty(mainOut, 'content main')

  // ---- injection-chain self-check -------------------------------------
  // The compiler bundles (produced by the vendor step) plus the content entry, really
  // evaluated once in a sandbox.
  assertInjectionChain(contentDir, vendorDir)

  // ---- mathjax.js ----------------------------------------------------
  // A separate bundle: the configuration has to take effect before the vendor mathjax
  // library.
  const mathjaxSource = resolve(paths.src, 'content', 'features', 'mathjax.ts')
  const mathjaxOut = join(contentDir, 'mathjax.js')
  await bundleScript(mathjaxSource, mathjaxOut, 'content mathjax', {
    // `version` is the "library has loaded" marker (the vendor script sets it
    // synchronously). Our pre-set configuration object has **no** version — which is
    // exactly the signal for "the configuration is in place, the library has not loaded".
    probe:
      'typeof MathJax !== "undefined" && !!MathJax && MathJax.version === undefined && ' +
      '!!MathJax.chtml && !!MathJax.chtml.fontURL',
    expect: 'a pre-configured `MathJax` without a `version` key',
  })
  assertNotEmpty(mathjaxOut, 'content mathjax')

  // ---- static assets -------------------------------------------------
  await copyStatic(
    resolve(paths.src, 'content', 'index.css'),
    join(contentDir, 'index.css'),
    'content index.css'
  )
  // themes.css holds **supplementary** styles (markdown-body typography plus the per-theme
  // ToC styles); it is not the same thing as the per-theme `/themes/<name>.css`, both are
  // needed.
  await copyStatic(
    resolve(paths.src, 'content', 'themes.css'),
    join(contentDir, 'themes.css'),
    'content themes.css'
  )
  await copyStatic(
    resolve(paths.src, 'content', 'assets', 'anchor.svg'),
    join(contentDir, 'anchor.svg'),
    'content anchor.svg'
  )

  console.log(`[content] ${browser}: content scripts written to dist/${browser}/content/`)
}

/** Copy one static asset and confirm it really landed and is not empty. */
async function copyStatic(source: string, target: string, label: string): Promise<void> {
  assertExists(source, `${label} source`)
  await mkdir(dirname(target), {recursive: true})
  await copyFile(source, target)
  assertExists(target, `${label} output`)
  assertNotEmpty(target, `${label} output`)
}
