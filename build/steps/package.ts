/**
 * The package step: assemble the artifacts and zip them into
 * `markdown-viewer-<browser>.zip` at the repository root.
 *
 * ## Two kinds of input
 *
 * - **Build output** (`background/` `content/` `themes/` `vendor/` `manifest.json`) has
 *   already been written into `dist/<browser>/` by the individual steps — this step only
 *   checks that it is there.
 * - **Static assets** (`icons/` `options/` `popup/` and `LICENSE`) still live at the
 *   repository root and are copied in unchanged. `options/` and `popup/` are deliberately
 *   not migrated to TypeScript in this rewrite.
 *
 * A missing file fails the build — a half-finished package would be installed as if it were
 * complete.
 */
import {copyFile, cp, rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {assertExists, assertNotEmpty} from '../lib/assert'
import {assertLocales} from '../lib/i18n'
import {paths} from '../lib/paths'
import {zipDir} from '../lib/zip'

type Browser = 'chrome' | 'firefox'

/**
 * The static directories copied from the repository root into the package.
 *
 * `_locales` is a directory name the browser defines (`chrome.i18n` looks up messages
 * there) — it must **not** be renamed or moved; anywhere else the browser simply never
 * looks.
 */
const STATIC_DIRS = ['icons', '_locales', 'options', 'popup'] as const

/**
 * The static **files** copied from the repository root into the package.
 *
 * `LICENSE` is a single file, not a directory — the recursive copy above does not apply.
 * The old pipeline (`build/package.sh`) copied it so that people who unpack the extension
 * (in-house builds, GitHub releases) get the licence text.
 */
const STATIC_FILES = ['LICENSE'] as const

/**
 * What the package must contain — a missing entry means some step did not run or failed.
 *
 * `manifest.json` and `background/index.js` are the floor for the extension even starting;
 * the rest is what the browser **actually fetches** (the popup HTML, the icon PNGs, the
 * theme CSS).
 */
const REQUIRED = [
  'manifest.json',
  'background/index.js',
  'content/main.js',
  'content/themes.css',
  'icons',
  '_locales/en/messages.json',
  '_locales/zh_CN/messages.json',
  'options/index.html',
  'popup/index.html',
  'popup/i18n.js',
  'themes',
  'vendor',
  'LICENSE',
] as const

export async function buildPackage(browser: Browser): Promise<void> {
  const distDir = resolve(paths.dist, browser)
  assertExists(distDir, `dist/${browser}`)

  // The message tables must have identical key sets and no empty `message` — otherwise the
  // UI is **blank**, and neither the tests nor the browser complain (`getMessage` returns
  // an empty string when it cannot find a key). Before the copy: a broken message table
  // should not produce a package at all.
  await assertLocales()

  // Static assets: copied in from the repository root. The target directory is cleared
  // first — leftovers from the previous round must not pass for this round's output.
  for (const dir of STATIC_DIRS) {
    const source = resolve(paths.root, dir)
    assertExists(source, `${dir} source`)
    const target = resolve(distDir, dir)
    await rm(target, {recursive: true, force: true})
    await cp(source, target, {recursive: true})
  }
  for (const file of STATIC_FILES) {
    const source = resolve(paths.root, file)
    assertExists(source, `${file} source`)
    await copyFile(source, resolve(distDir, file))
  }

  // Not one of the required entries may be missing.
  for (const entry of REQUIRED) {
    assertExists(resolve(distDir, entry), `package ${browser} ${entry}`)
  }

  const outFile = resolve(paths.root, `markdown-viewer-${browser}.zip`)
  await zipDir(distDir, outFile)
  assertNotEmpty(outFile, `package ${browser} archive`)
  console.log(`[package] ${browser}: wrote markdown-viewer-${browser}.zip`)
}
