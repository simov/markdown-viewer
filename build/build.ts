import {rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {paths} from './lib/paths'
import {buildVendor} from './steps/vendor'
import {buildThemes} from './steps/themes'
import {buildContent} from './steps/content'
import {buildBackground} from './steps/background'
import {buildUi} from './steps/ui'
import {buildManifest} from './steps/manifest'
import {buildPackage} from './steps/package'

/**
 * The build entry point: `bun run build chrome` / `bun run build firefox` /
 * `bun run build all`. A failing step fails the whole build — no half-finished output.
 */

const BROWSERS = ['chrome', 'firefox'] as const
type Browser = (typeof BROWSERS)[number]

/**
 * The order of the build steps.
 *
 * `manifest` runs **before** `themes`: the themes step clones cleanrmd from git, while
 * manifest only needs one JSON file that is already in the repository. Running manifest
 * first means a build with missing sources fails **deterministically** at that step (which
 * is what the sandboxed build test asserts) instead of reaching the clone that needs the
 * network.
 */
const STEPS: [string, (browser: Browser) => Promise<void>][] = [
  ['vendor', buildVendor],
  ['manifest', buildManifest],
  ['themes', buildThemes],
  ['content', buildContent],
  ['background', buildBackground],
  ['ui', buildUi],
  ['package', buildPackage],
]

/**
 * Remove the previous round's output: the `dist/<browser>/` directory and the
 * `markdown-viewer-<browser>.zip` at the repository root. The root zip has to go as well —
 * when a build fails halfway, last round's archive must not stay behind pretending to be
 * this round's output.
 */
export async function cleanArtifacts(
  browser: Browser,
  rootDir: string = paths.root,
  distDir: string = paths.dist,
): Promise<void> {
  await rm(resolve(distDir, browser), {recursive: true, force: true})
  await rm(resolve(rootDir, `markdown-viewer-${browser}.zip`), {force: true})
}

async function buildBrowser(browser: Browser): Promise<void> {
  // Clear the previous round first: leftover files or archives must not pass for this
  // round's output.
  await cleanArtifacts(browser)
  for (const [name, step] of STEPS) {
    console.log(`[build] ${browser}: ${name}`)
    await step(browser)
  }
}

async function main(): Promise<void> {
  const target = process.argv[2]
  if (target !== 'chrome' && target !== 'firefox' && target !== 'all') {
    console.error(`Invalid build target ${JSON.stringify(target ?? null)}. Expected one of: chrome, firefox, all.`)
    process.exit(1)
  }

  const browsers: Browser[] = target === 'all' ? [...BROWSERS] : [target]
  for (const browser of browsers) {
    await buildBrowser(browser)
  }
}

if (import.meta.main) {
  await main()
}
