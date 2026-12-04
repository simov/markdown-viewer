/**
 * The themes step: compile the theme CSS into `dist/<browser>/themes/`.
 *
 * The themes come from two places:
 * - `github` / `github-dark`: the npm package `github-markdown-css` (a devDependency, build
 *   time only);
 * - the other 33: cleanrmd v0.2.0 (shallow git clone).
 *
 * **The output file name does not imply the source path** — `mini.css` comes from
 * `minicss/minicss.css`, `classlesscss.css` from `classlesscss/classless.css`,
 * `modest.css` from `markdown-modest/markdown-modest.css`… so an explicit mapping table is
 * required (`CLEANRMD_SOURCES`), and the build asserts it matches `themeSpecs` in both
 * directions.
 *
 * Minification uses lightningcss (the old pipeline used csso). **The literals in the patch
 * list follow the minifier**: the old `build/themes/fix-themes.js` hard-coded csso's output
 * shape, and two of those literals simply do not exist in lightningcss's output (see the note
 * at `LITERAL_PATCHES`).
 *
 * A patch that does not match, or a missing source file, fails the build — never quietly
 * produce an empty or truncated artifact (spec §6.10).
 */
import {existsSync} from 'node:fs'
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {transform} from 'lightningcss'
import type {TransformResult} from 'lightningcss'
import {assertExists, assertNotEmpty} from '../lib/assert'
import {applyPatch, applyPatchAll} from '../lib/patch'
import {paths} from '../lib/paths'
import {themeSpecs} from '../../src/shared/theme-specs'
import type {ThemeSpec} from '../../src/shared/theme-specs'

type Browser = 'chrome' | 'firefox'

/**
 * Theme name → relative path under cleanrmd v0.2.0's `inst/resources/`.
 *
 * The output file name (`themeSpecs.file`) **does not imply** this path, so the table is
 * hand-written: one entry missing, one extra, or a name that does not line up fails the
 * build.
 */
export const CLEANRMD_SOURCES: Record<string, string> = {
  almond: 'almond/almond.css',
  awsm: 'awsm.css/awsm.css',
  axist: 'axist/axist.css',
  bamboo: 'bamboo/bamboo.css',
  basic: 'basic.css/basic.css',
  bolt: 'bolt.css/bolt.css',
  bullframe: 'bullframe/bullframe.css',
  classlesscss: 'classlesscss/classless.css',
  holiday: 'holiday/holiday.css',
  kacit: 'kacit/kacit.css',
  latex: 'latex.css/latex.css',
  marx: 'marx/marx.css',
  mini: 'minicss/minicss.css',
  modest: 'markdown-modest/markdown-modest.css',
  mvp: 'mvp.css/mvp.css',
  neat: 'neat.css/neat.css',
  new: 'new.css/new.css',
  'no-class': 'no-class/no-class.css',
  pico: 'picocss/pico.css',
  retro: 'markdown-retro/markdown-retro.css',
  sakura: 'sakura/sakura.css',
  'sakura-vader': 'sakura-vader/sakura-vader.css',
  semantic: 'semantic/semantic.css',
  simple: 'simplecss/simple.css',
  'style-sans': 'style-sans/style-sans.css',
  'style-serif': 'style-serif/style-serif.css',
  stylize: 'stylize/stylize.css',
  superstylin: 'superstylin/superstylin.css',
  tacit: 'tacit/tacit.css',
  vanilla: 'vanilla/vanilla.css',
  water: 'water/water.css',
  'water-dark': 'water-dark/water-dark.css',
  writ: 'writ/writ.css',
}

/** Theme name → source file inside the npm `github-markdown-css` package. */
export const GITHUB_SOURCES: Record<string, string> = {
  github: 'github-markdown-light.css',
  'github-dark': 'github-markdown-dark.css',
}

/**
 * Assert that the two source tables match `themeSpecs` in both directions.
 *
 * Parameterised (rather than reading the module tables directly) so a test can prove the
 * assertions really fail: one missing, one extra, a mismatched name, a duplicated output
 * file name — each of them has to fail the build.
 */
export function assertThemeSources(
  specs: Record<string, ThemeSpec>,
  githubSources: Record<string, string>,
  cleanrmdSources: Record<string, string>,
): void {
  const specNames = Object.keys(specs)
  const mapped = [...Object.keys(githubSources), ...Object.keys(cleanrmdSources)]
  const missing = specNames.filter(name => !mapped.includes(name))
  // `Object.hasOwn` rather than `in`: `in` walks the prototype chain, so keys like
  // `toString` / `constructor` would count as "present" and the extra-entry check would miss
  // them.
  const extra = mapped.filter(name => !Object.hasOwn(specs, name))
  const duplicated = mapped.filter((name, index) => mapped.indexOf(name) !== index)
  if (missing.length > 0 || extra.length > 0 || duplicated.length > 0) {
    throw new Error(
      'theme source mapping does not match themeSpecs: ' +
        `missing=${JSON.stringify(missing)} extra=${JSON.stringify(extra)} ` +
        `duplicated=${JSON.stringify(duplicated)}`,
    )
  }
  // Output file names must be unique: two themes writing the same file is a silent
  // overwrite.
  const files = Object.values(specs).map(spec => spec.file)
  const dupFiles = files.filter((file, index) => files.indexOf(file) !== index)
  if (dupFiles.length > 0) {
    throw new Error(`theme output file name is duplicated: ${JSON.stringify(dupFiles)}`)
  }
  // A source path must be a non-empty string — a matching key with an empty path is not a
  // mapping at all.
  const blank = [...Object.entries(githubSources), ...Object.entries(cleanrmdSources)]
    .filter(([, path]) => typeof path !== 'string' || path === '')
    .map(([name]) => name)
  if (blank.length > 0) {
    throw new Error(`theme source mapping has no path: ${JSON.stringify(blank)}`)
  }
}

/**
 * Literal patches: theme name → patch list. Each literal must appear **exactly once**
 * (`applyPatch`).
 *
 * **The literals are lightningcss's output**, not the source spelling. The old
 * `build/themes/fix-themes.js` hard-coded csso's output, so switching minifiers means
 * re-counting them.
 */
const LITERAL_PATCHES: Record<string, {from: string; to: string}[]> = {
  mini: [
    // Old script: `*,html` → `body`. csso merges rules with identical declarations, so `*`
    // and `html` became one `*,html`; lightningcss does not merge and emits `html,*` — the
    // same rule written the other way. Narrowing it to body serves the same purpose: the
    // universal selector must not hit every element.
    {from: 'html,*', to: 'body'},
    // Old script: `*,h5` → `body`. csso merged `*{font-size:1rem}` with
    // `h5{font-size:1rem}` into `*,h5{font-size:1rem}` and the old script turned that into
    // `body{font-size:1rem}`; lightningcss keeps two separate rules, so the `*` one is
    // narrowed to body — `font-size` is inherited, so h5 inherits 1rem from body and the net
    // effect matches the old artifact. The `h5` rule is left alone.
    {from: '*{font-size:1rem}', to: 'body{font-size:1rem}'},
  ],
  // Smooth scrolling makes the position jump around after a theme switch on an extension
  // page.
  latex: [{from: 'scroll-behavior:smooth', to: ''}],
  simple: [{from: 'scroll-behavior:smooth', to: ''}],
}

/**
 * Regexp patches: theme name → patch list.
 *
 * The github themes draw the anchor icon with `mask-image`, and the data URI has to be
 * rewritten to the extension's own `content/anchor.svg` (`__MSG_@@extension_id__` is replaced
 * by the browser at runtime with the real extension id). There is one occurrence for
 * `-webkit-mask-image` and one for `mask-image`; both must be patched.
 */
const REGEX_PATCHES: Record<string, {pattern: RegExp; to: (browser: Browser) => string}[]> = {
  github: [{pattern: /mask-image:url\(".*?"\)/g, to: anchorUrl}],
  'github-dark': [{pattern: /mask-image:url\(".*?"\)/g, to: anchorUrl}],
}

/** The anchor icon URL: chrome-extension:// on Chrome, moz-extension:// on Firefox. */
function anchorUrl(browser: Browser): string {
  const prefix = browser === 'firefox' ? 'moz' : 'chrome'
  return `mask-image:url("${prefix}-extension://__MSG_@@extension_id__/content/anchor.svg")`
}

/** Apply a theme's patches to the minified CSS. A patch that does not match fails the build. */
function applyThemePatches(name: string, css: string, browser: Browser): string {
  let out = css
  if (Object.hasOwn(LITERAL_PATCHES, name)) {
    for (const patch of LITERAL_PATCHES[name]) {
      out = applyPatch(out, patch.from, patch.to, `theme ${name}`)
    }
  }
  if (Object.hasOwn(REGEX_PATCHES, name)) {
    for (const patch of REGEX_PATCHES[name]) {
      out = applyPatchAll(out, patch.pattern, patch.to(browser), `theme ${name}`)
    }
  }
  return out
}

/** cleanrmd's repository and the pinned version. */
const CLEANRMD_REPO = 'https://github.com/gadenbuie/cleanrmd.git'
const CLEANRMD_TAG = 'v0.2.0'
/**
 * The commit of v0.2.0. Pinning the commit rather than just the tag: when the tag is moved
 * the build has to fail instead of quietly swapping in a different theme CSS (the patch
 * literals were counted against this commit's output).
 */
const CLEANRMD_COMMIT = '49f99f6722d282b31fb797478363b3d45cd7a5d3'

/**
 * The cleanrmd cache directory (relative to the repository root).
 *
 * **Inside the repository** rather than in the system temp directory: a sandboxed build
 * inside the repository (`dist/__cleanup-test__/`) then hits the same cache instead of
 * cloning over the network again — and the system temp directory gets cleaned up, which
 * would mean another network dependency.
 */
const CLEANRMD_CACHE = join('.cache', `cleanrmd-${CLEANRMD_TAG}`)

/** Clone attempts. The connection to github.com is occasionally reset on this machine. */
const CLONE_ATTEMPTS = 3

/**
 * Search upwards from the repository root for the cleanrmd cache; **null when absent** (the
 * caller then clones).
 *
 * Follows the `paths.nodeModules` pattern in `build/lib/paths.ts`: walk upwards from
 * `paths.root`. `start` must be a directory.
 */
export function findCleanrmdCache(start: string): string | null {
  let dir = resolve(start)
  for (;;) {
    const candidate = join(dir, CLEANRMD_CACHE)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** Run one git command; throws on failure. */
async function git(args: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(['git', '-C', cwd, ...args], {stdout: 'pipe', stderr: 'pipe'})
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (code !== 0) {
    const reason = stderr.trim() || stdout.trim() || `exit code ${code}`
    throw new Error(`git ${args.join(' ')} failed: ${reason}`)
  }
  return stdout.trim()
}

/**
 * Shallow-clone cleanrmd v0.2.0.
 *
 * The connection to github.com is occasionally reset here, hence the retries — but every
 * attempt is logged, and the reason has to be visible.
 */
async function cloneCleanrmd(target: string): Promise<void> {
  for (let attempt = 1; attempt <= CLONE_ATTEMPTS; attempt++) {
    await rm(target, {recursive: true, force: true})
    const proc = Bun.spawn(
      ['git', 'clone', '--depth', '1', '--branch', CLEANRMD_TAG, CLEANRMD_REPO, target],
      // stdout is ignored: nobody reads it, and a full pipe blocks the child process forever
      // (a hanging build instead of a failing one).
      {stdout: 'ignore', stderr: 'pipe'},
    )
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
    if (code === 0) return
    const reason = stderr.trim().split('\n').pop() || `exit code ${code}`
    if (attempt === CLONE_ATTEMPTS) {
      throw new Error(`cleanrmd clone failed after ${attempt} attempts: ${reason}`)
    }
    console.warn(`[themes] cleanrmd clone attempt ${attempt}/${CLONE_ATTEMPTS} failed: ${reason} — retrying`)
  }
}

/**
 * The cache must be a **clean** checkout.
 *
 * Comparing the commit SHA is not enough: a working tree that was edited, truncated or
 * half-written (an interrupted clone, antivirus software touching the shared directory,
 * someone editing the cache by hand) still matches the SHA, and the modified CSS would be
 * packaged while the build reports success. So the working-tree status is checked as well: a
 * dirty tree is reset, and a tree that will not reset is an error the caller
 * (`ensureCleanrmd`) answers by cloning a fresh copy.
 */
async function assertCleanrmdCheckout(dir: string): Promise<void> {
  const head = await git(['rev-parse', 'HEAD'], dir)
  if (head !== CLEANRMD_COMMIT) {
    throw new Error(
      `cleanrmd: ${CLEANRMD_TAG} resolved to ${head}, expected ${CLEANRMD_COMMIT} — the tag moved`,
    )
  }
  // Only tracked files: unrelated extra files in the cache directory do not affect the
  // build's inputs.
  const dirty = await git(['status', '--porcelain', '--untracked-files=no'], dir)
  if (dirty === '') return
  console.warn(`[themes] cleanrmd cache ${dir} has a modified working tree — resetting`)
  await git(['checkout', '--', '.'], dir)
  const after = await git(['status', '--porcelain', '--untracked-files=no'], dir)
  if (after !== '') {
    throw new Error(`cleanrmd cache working tree is still dirty after reset: ${after}`)
  }
}

/**
 * Get a cleanrmd checkout directory.
 *
 * The cache lives **inside the repository** (`<root>/.cache/cleanrmd-v0.2.0`) and is found
 * by searching upwards from the repository root, so a sandboxed build inside the repository
 * hits the same cache. An unusable cache (wrong version / dirty tree) means re-cloning —
 * better than failing outright, so the error from `assertCleanrmdCheckout` is caught here
 * and degraded into "clone again" (and the fresh clone is validated once more).
 */
async function ensureCleanrmd(): Promise<string> {
  const cached = findCleanrmdCache(paths.root)
  if (cached) {
    try {
      await assertCleanrmdCheckout(cached)
      return cached
    } catch (err) {
      console.warn(
        `[themes] cleanrmd cache ${cached} is unusable: ${(err as Error).message} — re-cloning`,
      )
    }
  }
  const target = join(paths.root, CLEANRMD_CACHE)
  // The staging directory lives **inside the repository** (same volume as the target):
  // `rename` cannot cross volumes, and renaming from the system temp directory into the
  // repository fails with EXDEV on Windows.
  await mkdir(dirname(target), {recursive: true})
  const staging = join(dirname(target), `.cleanrmd-staging-${process.pid}`)
  try {
    await cloneCleanrmd(staging)
    await assertCleanrmdCheckout(staging)
    await rm(target, {recursive: true, force: true})
    await rename(staging, target)
    return target
  } finally {
    await rm(staging, {recursive: true, force: true})
  }
}

/**
 * The themes that need error recovery — **only modest**.
 *
 * cleanrmd's `markdown-modest.css` has two misplaced `@import`s (remote Google Fonts, after
 * other rules), which lightningcss's strict mode rejects outright. The old csso pipeline
 * dropped them as well (the extension CSP forbids remote stylesheets, so those two fonts were
 * never loaded here anyway), so recovery is enabled for this theme alone and lightningcss's
 * warnings are printed.
 *
 * The other 34 themes are **strict**: a real CSS syntax error (cleanrmd changed upstream, the
 * cache file was corrupted) must fail the build instead of dropping the rule, printing a
 * warning and shipping a stylesheet that was silently truncated.
 */
const RECOVERY_THEMES = new Set(['modest'])

/**
 * Minify theme CSS.
 *
 * In strict mode a parse failure throws — and the message has to carry the theme name, or the
 * build log does not show which theme's source is broken.
 */
export function minifyTheme(source: string, name: string): string {
  const options = {filename: name, code: Buffer.from(source), minify: true}
  let result: TransformResult
  try {
    result = RECOVERY_THEMES.has(name)
      ? transform({...options, errorRecovery: true})
      : transform(options)
  } catch (err) {
    throw new Error(`theme ${name}: minify failed: ${(err as Error).message}`)
  }
  for (const warning of result.warnings) {
    console.warn(`[themes] ${name}: ${warning.message}`)
  }
  return result.code.toString()
}

/**
 * The complete artifact of one theme: minify + patch.
 *
 * Extracted so "what happens when one theme's source is broken" is testable on its own — a
 * build failure has to be loud.
 */
export function buildThemeCss(name: string, source: string, browser: Browser): string {
  return applyThemePatches(name, minifyTheme(source, name), browser)
}

/** The github-markdown-css source file inside node_modules. */
function githubSource(file: string): string {
  // Resolved from this file using Node/Bun's module rules: the build script may be copied
  // into a sandbox to run (see tests/build/cleanup.test.ts), and the sandbox has no
  // node_modules of its own — but its parent directory does.
  const path = Bun.resolveSync(`github-markdown-css/${file}`, import.meta.path)
  assertExists(path, `github-markdown-css ${file}`)
  return path
}

/** The source path of a theme. The two github ones come from npm, the rest from cleanrmd. */
function sourcePath(name: string, resources: string): string {
  if (Object.hasOwn(GITHUB_SOURCES, name)) {
    return githubSource(GITHUB_SOURCES[name])
  }
  const relative = Object.hasOwn(CLEANRMD_SOURCES, name) ? CLEANRMD_SOURCES[name] : null
  if (!relative) {
    throw new Error(`theme ${name}: no source path in the theme source mapping`)
  }
  return join(resources, relative)
}

export async function buildThemes(browser: Browser): Promise<void> {
  assertThemeSources(themeSpecs, GITHUB_SOURCES, CLEANRMD_SOURCES)

  const themesDir = resolve(paths.dist, browser, 'themes')
  // Clear it first: leftovers from the previous round must not pass for this round's output.
  await rm(themesDir, {recursive: true, force: true})
  await mkdir(themesDir, {recursive: true})

  const cleanrmd = await ensureCleanrmd()
  const resources = join(cleanrmd, 'inst', 'resources')

  for (const [name, spec] of Object.entries(themeSpecs)) {
    const source = sourcePath(name, resources)
    assertExists(source, `theme ${name} source`)
    const css = buildThemeCss(name, await readFile(source, 'utf8'), browser)
    const target = join(themesDir, spec.file)
    await writeFile(target, css)
    // The artifact must be non-empty: a zero-byte theme CSS is the same as no output
    // (spec §6.10).
    assertNotEmpty(target, `theme ${name} output`)
  }

  console.log(
    `[themes] ${browser}: wrote ${Object.keys(themeSpecs).length} theme CSS files to dist/${browser}/themes/`,
  )
}
