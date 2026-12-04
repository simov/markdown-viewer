/**
 * The ui step: produce the MDC assets the options page and the popup depend on.
 *
 * Output (both under `dist/<browser>/vendor/`):
 *
 * | Artifact | Source |
 * |---|---|
 * | `mdc.min.css` | `src/ui/mdc.scss` (dart-sass compile → lightningcss minify) |
 * | `mdc.min.js` | `src/ui/mdc.mjs` (bun build → IIFE) |
 *
 * ## Why not the old rollup + node-sass
 *
 * The old pipeline kept a separate package.json and a separate set of
 * rollup/terser/node-sass inside `build/mdc/`. The new pipeline has one dependency
 * manifest — the root `package.json` — so MDC goes through the same toolchain: dart-sass
 * (`sass`) + lightningcss + `bun build`. The old `build/mdc/` directory is gone.
 *
 * ## The sass deprecation warnings are expected noise
 *
 * MDC 0.37's scss is written in the `@import` era, and dart-sass 1.80+ emits a deprecation
 * warning for `@import` (plus a string of slash-div warnings). **That is noise, not an
 * error** — do not rewrite MDC's scss to silence it, and do not compromise with something
 * like `errorRecovery`. But **a compile failure has to be loud**.
 */
import {mkdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {compile} from 'sass'
import {transform} from 'lightningcss'
import {assertExists, assertNotEmpty} from '../lib/assert'
import {assertBundleAlive, bunBuild} from '../lib/bundle'
import {paths} from '../lib/paths'

type Browser = 'chrome' | 'firefox'

/**
 * The minimal globals `mdc.min.js` needs when evaluated in a sandbox.
 *
 * MDC's three components touch no DOM at **module top level** — the DOM is only used
 * inside the constructors. Only a `console` is needed (so errors during evaluation can be
 * printed).
 */
const MDC_STUBS: Record<string, unknown> = {
  console: {log() {}, warn() {}, error() {}},
}

export async function buildUi(browser: Browser): Promise<void> {
  const vendorDir = resolve(paths.dist, browser, 'vendor')
  await mkdir(vendorDir, {recursive: true})

  // ---- mdc.min.css ---------------------------------------------------
  const scss = resolve(paths.src, 'ui', 'mdc.scss')
  assertExists(scss, 'mdc scss source')
  const compiled = compile(scss, {loadPaths: [paths.nodeModules]})
  const css = transform({
    filename: 'mdc.css',
    code: Buffer.from(compiled.css),
    minify: true,
  }).code.toString()
  const cssOut = join(vendorDir, 'mdc.min.css')
  await writeFile(cssOut, css)
  assertExists(cssOut, 'mdc css output')
  assertNotEmpty(cssOut, 'mdc css output')

  // ---- mdc.min.js ----------------------------------------------------
  const entry = resolve(paths.src, 'ui', 'mdc.mjs')
  assertExists(entry, 'mdc js source')
  const jsOut = join(vendorDir, 'mdc.min.js')
  await bunBuild(
    ['--format', 'iife', '--target', 'browser', '--minify', '--outfile', jsOut, entry],
    'mdc js',
  )
  assertExists(jsOut, 'mdc js output')
  assertNotEmpty(jsOut, 'mdc js output')

  // Liveness assertion: `bun build --format iife` **exports nothing** — the exports are
  // dropped. The artifact has to assign the global `mdc` itself; if it does not, it is dead
  // and options/popup crash immediately.
  assertBundleAlive(
    [{path: jsOut, label: 'mdc bundle'}],
    {
      probe:
        'typeof mdc !== "undefined" && mdc && ' +
        'mdc.ripple && typeof mdc.ripple.MDCRipple === "function" && ' +
        'mdc.tabs && typeof mdc.tabs.MDCTabBar === "function" && ' +
        'mdc.textfield && typeof mdc.textfield.MDCTextField === "function"',
      expect: 'a global `mdc` with `ripple.MDCRipple`, `tabs.MDCTabBar` and `textfield.MDCTextField`',
      stubs: MDC_STUBS,
    },
    'mdc js',
  )

  console.log(`[ui] ${browser}: MDC assets written to dist/${browser}/vendor/`)
}
