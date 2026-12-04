/**
 * Artifact liveness assertion: **actually evaluate** the artifact in a minimal sandbox and
 * assert that it set up the globals it is supposed to.
 *
 * ## Why this is not optional
 *
 * `bun build --format iife` against a **CommonJS entry** wraps the module body in a lazy
 * thunk that is **never called**. Measured (bundling `prismjs/prism.js` directly):
 *
 * ```
 * (()=>{var N=(g,d)=>()=>(d||g((d={exports:{}}).exports,d),d.exports);
 *        var Q=N(function(ee,R){ …the whole Prism core… });
 *        …})();
 * ```
 *
 * `Q` is the CommonJS module wrapped by `N` — and `N` returns a function that is **never
 * called**. So the artifact:
 *
 * - **evaluates fine, throws nothing**;
 * - **never sets `window.Prism`**;
 * - **and the build says not a word**.
 *
 * The symptom is "code blocks in any non-core language get no highlighting" — exactly what
 * upstream issue #271 reports, with no error anywhere. A text assertion
 * (`assertContains`) cannot catch it: a dead bundle still contains that text.
 *
 * ## The sandbox
 *
 * A separate `node:vm` context: globals set by the artifact **do not leak into the real
 * global** (neither the build process nor the test process is affected).
 *
 * A fresh context has `globalThis` but **no `window` and no `global`**. In a browser
 * `window === globalThis`, so that alias is added explicitly here — otherwise Prism takes
 * its `typeof window === 'undefined'` branch, attaches `Prism` to a temporary object, and
 * the check reports a perfectly good artifact as dead.
 */
import {readFileSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import vm from 'node:vm'
import {assertExists} from './assert'

/** What an artifact has to set up to count as "alive". */
export type BundleLiveness = {
  /** An expression evaluated in the sandbox; the result must be truthy. */
  probe: string
  /** A human-readable description of that expectation, used in the error message. */
  expect: string
  /** The minimal globals needed for evaluation (without the `window` alias). */
  stubs?: Record<string, unknown>
}

/** An artifact to evaluate, in order. */
export type BundleFile = {
  /** Path of the artifact. */
  path: string
  /** The name used in error messages. */
  label: string
}

/**
 * Assert that evaluating these artifacts sets up what is expected.
 *
 * `files` are evaluated in order — later ones may rely on globals an earlier one set (the
 * Prism autoloader needs the core to have run, for instance). The last one is **the artifact
 * under test**.
 *
 * Throws on failure with a message that states three things: **which artifact**, **what was
 * expected**, **what was actually found**.
 */
export function assertBundleAlive(
  files: BundleFile[],
  liveness: BundleLiveness,
  label: string,
): void {
  const context: Record<string, unknown> = {...(liveness.stubs ?? {})}
  vm.createContext(context)
  // In a browser `window === globalThis`; add that alias explicitly here.
  vm.runInContext('globalThis.window = globalThis', context)

  for (const file of files) {
    let code: string
    try {
      code = readFileSync(file.path, 'utf8')
    } catch (err) {
      throw new Error(`${label}: cannot read ${file.label}: ${(err as Error).message}`)
    }
    try {
      vm.runInContext(code, context, {filename: file.label})
    } catch (err) {
      throw new Error(`${label}: evaluating ${file.label} threw: ${(err as Error).message}`)
    }
  }

  let actual: unknown
  try {
    actual = vm.runInContext(liveness.probe, context)
  } catch (err) {
    throw new Error(`${label}: probing for ${liveness.expect} threw: ${(err as Error).message}`)
  }

  if (!actual) {
    throw new Error(
      `${label}: bundle is dead — expected ${liveness.expect}, got ${describe(actual)}`,
    )
  }
}

/** Describe a probe result in a readable way. */
function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
    return `an object with keys [${keys.join(', ')}]`
  }
  return String(value)
}

/**
 * Run `bun build` once; throws on failure — a failed build has to be loud.
 */
export async function bunBuild(args: string[], label: string): Promise<void> {
  const proc = Bun.spawn([process.execPath, 'build', ...args], {stdout: 'pipe', stderr: 'pipe'})
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (code !== 0) {
    throw new Error(`${label}: bun build failed with exit code ${code}: ${stderr.trim() || stdout.trim()}`)
  }
}

/**
 * Bundle a script into an IIFE artifact and assert that the artifact is **alive**.
 *
 * `prismjs`'s `prism.js` is CommonJS (it contains `module.exports`). Running
 * `bun build --format iife` on it directly produces an artifact that **never executes**: a
 * CommonJS entry is wrapped as a lazy module under the iife format, the module body never
 * runs, `window.Prism` is never set, and the build reports no error at all.
 *
 * So bundling goes through an ESM entry (which imports the target script): an ESM entry
 * executes the imported CommonJS module immediately, and the artifact actually has an
 * effect.
 *
 * The **liveness assertion** still runs afterwards: the artifact is really evaluated in a
 * minimal sandbox and checked for the expected globals. The ESM entry alone is not enough —
 * if someone ever switches back to bundling the CJS entry directly, the liveness assertion
 * catches it on the spot (see the top of this file).
 *
 * `preload` are the files to run **before** this artifact (the autoloader needs the Prism
 * core to have run first; the content script's `main.js` needs a compiler bundle to have
 * created the namespace).
 */
export async function bundleScript(
  source: string,
  outFile: string,
  label: string,
  liveness: BundleLiveness,
  preload: BundleFile[] = [],
): Promise<void> {
  assertExists(source, `${label} source`)
  const dir = await mkdtemp(join(tmpdir(), 'mdv-bundle-'))
  try {
    const entry = join(dir, 'entry.mjs')
    // Absolute paths with forward slashes: an import specifier with backslashes does not
    // resolve well on Windows.
    await writeFile(entry, `import ${JSON.stringify(source.replace(/\\/g, '/'))}\n`)
    await bunBuild(['--format', 'iife', '--target', 'browser', '--minify', '--outfile', outFile, entry], label)
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
  assertExists(outFile, `${label} output`)
  assertBundleAlive([...preload, {path: outFile, label: `${label} bundle`}], liveness, label)
}
