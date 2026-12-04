/**
 * The vendor step: copy the third-party artifacts (prism / mermaid / mathjax / the compiler
 * bundles, …) into `dist/<browser>/vendor/`.
 *
 * There are only five post-processing steps:
 * 1. mermaid's `Function("return this")` becomes `(() => globalThis)` (CSP fix);
 * 2. mermaid's GWT (ELK) `$wnd` is pinned to `globalThis` (in a Firefox content script
 *    `window` is the Xray window, so `window.Math.max` is not visible →
 *    `d.Math.max is not a function`);
 * 3. MathJax's global object `oi` is pinned to `globalThis` (the same trap: `oi` picks
 *    `window`, which is the Xray window on Firefox → the configuration and the API land on
 *    two different objects → `MathJax.loader.checkVersion is not a function`, see
 *    `patchMathJaxGlobal`);
 * 4. the Prism theme CSS has the declarations that would override the page's own styling
 *    stripped (background / radius / padding / margin);
 * 5. a self-contained `prism/prism-raku.min.js` is generated (raku aliased to perl).
 *
 * A `prism-deps.json` is generated as well: the dependency map the background uses when it
 * injects non-core languages on demand (see `buildPrismDeps`).
 *
 * Everything else is a plain copy. Patches always go through `applyPatchAll` — no match means
 * the build fails, never a silently half-patched artifact (spec §2.8).
 */
import {copyFile, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {transform} from 'lightningcss'
import {assertExists} from '../lib/assert'
import {assertBundleAlive, bunBuild, bundleScript} from '../lib/bundle'
import type {BundleFile} from '../lib/bundle'
import {applyPatch, applyPatchAll} from '../lib/patch'
import {paths} from '../lib/paths'

/**
 * The declarations to strip from the Prism theme CSS, one list per theme.
 *
 * **The literals are the minifier's output**, not the spelling in Prism's source. In the
 * source the half-transparent token background is `background: hsla(0, 0%, 100%, .5)`; the
 * old csso pipeline minified that to `rgba(255,255,255,.5)` and the old script matched that
 * literal, while lightningcss emits `#ffffff80` — the literal follows the minifier. Changing
 * minifiers means re-checking the whole list, otherwise styles silently stay in.
 *
 * - `border-radius:.3em` appears **twice** in okaidia, so `applyPatchAll` is used
 *   throughout: the old string-replace version only changed the first occurrence and the
 *   second one was a permanent escapee.
 * - The list was counted against lightningcss's minified output; any entry that does not
 *   match fails the build (spec §2.8), so the list has to correspond exactly to the current
 *   minifier's output.
 */
const PRISM_THEMES = [
  {
    source: 'prism.css',
    target: 'prism.min.css',
    literals: [
      'background:0 0;',
      'background:#f5f2f0',
      // lightningcss minified the source's `hsla(0,0%,100%,.5)` to this eight-digit hex.
      'background:#ffffff80',
      'border-radius:.3em',
      'padding:1em;',
      'margin:.5em 0;',
    ],
  },
  {
    source: 'prism-okaidia.css',
    target: 'prism-okaidia.min.css',
    // okaidia's output has no half-transparent token background (no `#ffffff80`), hence no
    // such entry here.
    literals: ['background:0 0;', 'background:#272822', 'border-radius:.3em', 'padding:1em;', 'margin:.5em 0;'],
  },
]

/**
 * mermaid's `Function("return this")` has to become `(() => globalThis)`.
 *
 * Firefox's extension CSP forbids the `Function()` constructor, and evaluating it is a hard
 * failure — the whole extension stops working on Firefox. In mermaid 12.4.0's dist the line
 * sits in the short-circuit position of a `||`
 * (`hzn=ske||uzn||Function("return this")()`), so it might never be evaluated — but that is
 * not a gamble worth taking.
 *
 * Same semantics: `Function("return this")()` returns the global object, and so does
 * `(() => globalThis)()`.
 *
 * No match means the build fails — when mermaid really changes, the build has to tell us
 * loudly instead of leaving a CSP hazard behind.
 *
 * The old `build/mermaid/fix-csp-issue.js` was this logic; its comments linked:
 * - https://github.com/mermaid-js/mermaid/issues/5378
 * - https://discourse.mozilla.org/t/cannot-inject-a-javascript-file-because-of-a-csp-limitations/128649
 */
const MERMAID_CSP_PATTERN = 'Function("return this")'
const MERMAID_CSP_REPLACEMENT = '(() => globalThis)'

/** Prism upstream still has no raku grammar (issue #271), so raku is aliased to perl. */
const RAKU_ALIAS = 'Prism.languages.raku=Prism.languages.rakumod=Prism.languages.perl;'

/**
 * The languages already present in the Prism core bundle (`prism.min.js`).
 *
 * `prism.min.js` = core + markup + css + clike + javascript. Languages in the core bundle do
 * **not** have to be injected separately — measured: 74 component files use
 * `Prism.languages.extend('<base>')`, with the base languages distributed as clike 31 /
 * markup 12 / javascript 6 / c 6 / javadoclike 3 / css 3 / json 2 / haskell 2 / cpp 2, and
 * clike / markup / css / javascript are all in the core bundle, so most dependencies are
 * satisfied automatically.
 */
const PRISM_CORE_LANGUAGES = ['markup', 'css', 'clike', 'javascript']

/**
 * The minimal DOM stub `prism.min.js` needs when evaluated in a sandbox.
 *
 * Each entry maps to something prism.js actually does:
 * - `document.currentScript: null` — `Prism.util.currentScript()` reads it; when it is null
 *   it falls back to the IE11 branch that parses an error stack for `src`, which needs
 *   `getElementsByTagName` to return null. **Returning null is what we want**: the
 *   `script.getAttribute('data-manual')` block in core then does not run (`data-manual` is
 *   read from the script element, not from documentElement).
 * - `document.readyState` — decides between the DOMContentLoaded path and immediate
 *   highlighting. `'complete'` → goes through `window.requestAnimationFrame` /
 *   `window.setTimeout`.
 * - `setTimeout` — the fallback for that path (a sandbox has no timers; without it that is a
 *   ReferenceError).
 * - `Element` — prism.js patches `Element.prototype.matches` at top level.
 *
 * This is **rebuilt on every call**: the sandbox only shallow-copies, and if the `Element`
 * class were shared prism would write `matches` onto the shared prototype (measured: it
 * does).
 *
 * This is not a real browser, just the smallest environment that lets the artifact run its
 * top-level code.
 */
export function prismStubs(): Record<string, unknown> {
  return {
    document: {
      currentScript: null,
      readyState: 'complete',
      getElementsByTagName: () => [],
    },
    setTimeout() {},
    Element: class {},
  }
}

/**
 * The minimal globals the three compiler bundles need **when loading**.
 *
 * Only remark needs `document`: remark-html's dependency chain (entity decoding) calls
 * `document.createElement` at module top level. markdown-it and marked touch no DOM at all.
 *
 * The content script has a real `document`, so this stub only exists to let the build evaluate
 * the artifact — it does not represent a real browser.
 */
const COMPILER_STUBS: Record<string, Record<string, unknown>> = {
  'markdown-it': {},
  marked: {},
  remark: {document: {createElement: () => ({innerHTML: '', textContent: ''})}},
}

/**
 * A third-party path inside node_modules, e.g. `pkg('prismjs', 'themes', 'prism.css')`.
 *
 * How node_modules is located lives in `build/lib/paths.ts` (`paths.nodeModules`) — the ui
 * step uses the same one, do not reinvent it here.
 */
function pkg(...segments: string[]): string {
  return join(paths.nodeModules, ...segments)
}

/** Copy one file and confirm it really landed. */
async function copyFileTo(source: string, target: string, label: string): Promise<void> {
  assertExists(source, `${label} source`)
  await mkdir(dirname(target), {recursive: true})
  await copyFile(source, target)
  assertExists(target, `${label} output`)
}

/** Copy every matching file of a directory; matching nothing fails the build. */
async function copyDirFiles(
  sourceDir: string,
  targetDir: string,
  matches: (name: string) => boolean,
  label: string,
): Promise<void> {
  assertExists(sourceDir, `${label} source directory`)
  const names = (await readdir(sourceDir)).filter(matches)
  if (names.length === 0) {
    throw new Error(`${label}: no file matched in ${sourceDir}`)
  }
  await mkdir(targetDir, {recursive: true})
  for (const name of names) {
    await copyFileTo(join(sourceDir, name), join(targetDir, name), label)
  }
}

/** Escape a regexp literal: patch-list strings must match literally, not be interpreted. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Minify a theme CSS and strip those declarations; a literal that does not match fails the build. */
async function buildPrismTheme(theme: (typeof PRISM_THEMES)[number], vendorDir: string): Promise<void> {
  const source = await readFile(pkg('prismjs', 'themes', theme.source), 'utf8')
  let css = transform({filename: theme.source, code: Buffer.from(source), minify: true}).code.toString()
  for (const literal of theme.literals) {
    css = applyPatchAll(css, new RegExp(escapeRegExp(literal), 'g'), '', `prism theme ${theme.source}`)
  }
  const target = join(vendorDir, theme.target)
  await writeFile(target, css)
  assertExists(target, `prism theme ${theme.source}`)
}

/** Generate the self-contained raku grammar: the perl grammar plus one aliasing line. */
async function buildPrismRaku(vendorDir: string): Promise<void> {
  const perl = await readFile(pkg('prismjs', 'components', 'prism-perl.min.js'), 'utf8')
  const target = join(vendorDir, 'prism', 'prism-raku.min.js')
  await writeFile(target, `${perl}\n${RAKU_ALIAS}`)
  assertExists(target, 'prism raku')
}

/**
 * Scan a component file for "which languages does this one depend on".
 *
 * Prism spells dependencies as `Prism.languages.extend('<base>', …)` — **the first argument
 * is the language being extended**, not the new name (`Prism.languages.c =
 * Prism.languages.extend('clike', …)` means c depends on clike). `insertBefore` /
 * `insertAfter` work the same way: the key they operate on has to exist already.
 *
 * Once a component file is wrapped in an IIFE the receiver gets renamed
 * (`e.languages.extend(…)`), so the match is on `.languages.extend(` rather than
 * `Prism.languages.extend(`.
 *
 * The referenced language must **actually have a file** — `inside` and similar grammar token
 * names are not languages; anything unrecognised is dropped.
 */
export function scanPrismDeps(entries: {language: string, code: string}[]): Record<string, string[]> {
  const known = new Set(entries.map((entry) => entry.language))
  const deps: Record<string, string[]> = {}

  for (const entry of entries) {
    const found = new Set<string>()
    for (const match of entry.code.matchAll(/\.languages\.extend\(\s*["']([a-z0-9-]+)["']/g)) {
      found.add(match[1])
    }
    for (const match of entry.code.matchAll(
      /\.languages\.(?:insertBefore|insertAfter)\(\s*["']([a-z0-9-]+)["']/g,
    )) {
      found.add(match[1])
    }
    found.delete(entry.language)
    deps[entry.language] = [...found].filter((language) => known.has(language)).sort()
  }

  return deps
}

/**
 * Work out the **injection order** for each language (dependencies first, the language itself
 * last).
 *
 * Languages in the core bundle are removed — they ship with `prism.min.js`.
 *
 * Cycles (a `prism-markup` extending itself, say) are cut here: what gets cut is that
 * self-reference, which does not affect real dependencies.
 */
export function prismInjectionOrder(
  direct: Record<string, string[]>,
  core: string[],
): Record<string, string[]> {
  const isCore = new Set(core)
  const result: Record<string, string[]> = {}

  function closure(language: string, stack: string[]): string[] {
    const cached = result[language]
    if (cached) return cached
    if (stack.includes(language)) return []

    const out: string[] = []
    for (const dependency of direct[language] ?? []) {
      for (const item of closure(dependency, [...stack, language])) {
        if (!out.includes(item)) out.push(item)
      }
      if (!isCore.has(dependency) && !out.includes(dependency)) out.push(dependency)
    }
    if (!isCore.has(language) && !out.includes(language)) out.push(language)

    result[language] = out
    return out
  }

  for (const language of Object.keys(direct)) {
    closure(language, [])
  }

  return result
}

/**
 * Generate `vendor/prism-deps.json` — the dependency map the background uses when it injects
 * non-core languages on demand.
 *
 * Shape:
 * ```json
 * {"core": ["markup", "css", "clike", "javascript"],
 *  "deps": {"cpp": ["c", "cpp"], "python": ["python"]}}
 * ```
 * `deps[lang]` is the sorted injection list (dependencies first), with core languages
 * removed. The key set is the list of "languages Prism has".
 *
 * ## The key set comes from what is **actually shipped**
 *
 * Dependencies are scanned from `node_modules/prismjs/components` (`extend('<base>')`), but
 * the **keys** come from the real output in `vendor/prism/` — the two are not the same thing:
 *
 * `prism-raku.min.js` is **generated at build time** (the perl grammar plus a raku alias), and
 * Prism upstream has no raku at all, so scanning the components directory **never finds it**.
 * A table built from node_modules alone would make the runtime treat raku as an unknown
 * language and skip it — the #271 fix claimed in spec §7 would only be half done (the build
 * half done, the runtime half out of reach).
 */
async function buildPrismDeps(vendorDir: string): Promise<void> {
  // Dependencies: scanned from the component files in node_modules.
  const componentsDir = pkg('prismjs', 'components')
  const names = (await readdir(componentsDir)).filter(
    (name) => name.startsWith('prism-') && name.endsWith('.min.js'),
  )

  const entries: {language: string, code: string}[] = []
  for (const name of names) {
    entries.push({
      language: name.slice('prism-'.length, -'.min.js'.length),
      code: await readFile(join(componentsDir, name), 'utf8'),
    })
  }
  const direct = scanPrismDeps(entries)

  // The key set: the language list that is **actually shipped**.
  const shipped = (await readdir(join(vendorDir, 'prism')))
    .filter((name) => name.startsWith('prism-') && name.endsWith('.min.js'))
    .map((name) => name.slice('prism-'.length, -'.min.js'.length))
  const shippedSet = new Set(shipped)

  // Languages generated at build time (raku) have no dependencies — it is a self-contained
  // perl.
  const all: Record<string, string[]> = {...direct}
  for (const language of shipped) {
    if (!all[language]) all[language] = []
  }

  const order = prismInjectionOrder(all, PRISM_CORE_LANGUAGES)

  const deps: Record<string, string[]> = {}
  for (const language of shipped) {
    // Only inject files that really exist.
    deps[language] = (order[language] ?? []).filter((item) => shippedSet.has(item))
  }

  const target = join(vendorDir, 'prism-deps.json')
  await writeFile(target, JSON.stringify({core: PRISM_CORE_LANGUAGES, deps}))
  assertExists(target, 'prism deps')
}

/**
 * Turn `Function("return this")` in the mermaid artifact into `(() => globalThis)`.
 *
 * No match throws — when mermaid changes its spelling the build has to be told loudly, not
 * left with a CSP hazard that breaks the whole extension on Firefox (Firefox's extension CSP
 * forbids the `Function()` constructor, and evaluating it is a hard failure).
 */
export function patchMermaidCsp(source: string): string {
  return applyPatchAll(
    source,
    new RegExp(escapeRegExp(MERMAID_CSP_PATTERN), 'g'),
    MERMAID_CSP_REPLACEMENT,
    'mermaid csp',
  )
}

/**
 * mermaid contains **two unrelated** "grab the global object" code paths; do not conflate
 * them again:
 *
 * 1. **lodash's `root`** (`Dp`, bundled three times in mermaid):
 *    ```js
 *    root = (global check) || (self check) || Function("return this")()
 *    ```
 *    This is what `patchMermaidCsp` touches. In Firefox's extension sandbox it gets
 *    `globalThis` through the third branch (the first two do not apply), so the CSP patch is
 *    **mandatory**.
 *
 * 2. **GWT's `$wnd`** (ELK, `d`): see `patchMermaidGwtGlobal`. **That** is the real cause of
 *    `d.Math.max is not a function`, and its decision chain contains neither
 *    `self.Object===Object` nor `Function("return this")`.
 *
 * The guard below only affects path 1 (lodash's `root`) and is **defensive**: if some Firefox
 * version/profile has `self.Object===Object`, `root` would land on that **Xray window** — and
 * Xray cannot see the own properties of native objects, so `root.Date.now` /
 * `root.Math.max` would all be undefined. Requiring "`self.Math.max` must be a function"
 * stops it from taking `self` as the global object.
 *
 * - In a page's main world `self.Math.max` is a function → the decision is unchanged,
 *   behaviour identical;
 * - in a content-script sandbox `self.Math.max` is undefined → falls back to `globalThis`.
 *
 * ⚠️ It does **not** fix `d.Math.max`: measured, `d` is GWT's `$wnd`, unrelated to `root`.
 */
export const MERMAID_SELF_CHECK_PATTERN =
  'typeof self=="object"&&self&&self.Object===Object&&self'

export const MERMAID_SELF_CHECK_REPLACEMENT =
  MERMAID_SELF_CHECK_PATTERN +
  '&&typeof self.Math=="object"&&typeof self.Math.max=="function"'

/**
 * Add a guard to lodash's `root` decision: without a function `self.Math.max`, `self` is not
 * used.
 *
 * No match throws — when mermaid changes its spelling the build has to be told loudly.
 */
export function patchMermaidGlobalDetection(source: string): string {
  return applyPatchAll(
    source,
    new RegExp(escapeRegExp(MERMAID_SELF_CHECK_PATTERN), 'g'),
    MERMAID_SELF_CHECK_REPLACEMENT,
    'mermaid global detection',
  )
}

/**
 * **The real root cause of `d.Math.max is not a function`, and the fix.**
 *
 * ## The evidence (all checked character by character in the built artifact, not inferred)
 *
 * mermaid 12.4.0's `dist/mermaid.min.js` inlines ELK as a browserify module, and GWT's
 * bootstrap looks **exactly** like this (there is only **one** occurrence in
 * `mermaid.min.js`):
 *
 * ```js
 * 2:[function(a,l,u){(function(f){(function(){"use strict";
 *   var d;typeof window<"u"?d=window:typeof f<"u"?d=f:typeof self<"u"&&(d=self);
 * ```
 *
 * (`typeof x<"u"` is terser's minification of `typeof x != "undefined"`.)
 *
 * So **`d` = `$wnd` = `window`**, and `d` is used 800+ times inside ELK: `d.Math.max` /
 * `d.Math.min` / `d.Date` / `d.setTimeout`. The throwing site `IPt` is literally
 * `function IPt(e){var n;return e=d.Math.max(e,2),…}` in the artifact, matching the user's
 * stack (`IPt@…/vendor/mermaid.min.js`) character for character.
 *
 * **In a Firefox content script `window` is the page's Xray window**: `window.Math` is
 * reachable but its own property `max` is not visible → `d.Math.max` is `undefined` → "not a
 * function". Chrome's isolated world has its own set of built-ins, so `window.Math.max` works
 * there — only Firefox crashes.
 *
 * That also explains "only diagrams that need layout crash": sequenceDiagram / pie / journey /
 * gantt do not go through ELK, while flowchart / classDiagram / stateDiagram-v2 do.
 *
 * ## The earlier misdiagnosis (recorded so it is not repeated)
 *
 * A previous round took `d` for lodash's `root` (`ske||uzn||Function("return this")()`) and
 * guarded `self.Object===Object` — **that snippet is 70 KB away in the artifact and belongs
 * to another module**, so changing it of course had no effect. The probe then "worked out"
 * that `$wnd` would be `globalThis` (because it measured the `global`/`self` branches),
 * contradicting the error itself.
 *
 * ## The fix
 *
 * Replace GWT's whole decision with `globalThis`: in a content-script sandbox `globalThis` is
 * the sandbox's own global, where `Math` / `Date` / `setTimeout` are real; in a page's main
 * world `globalThis` **is** `window`, so behaviour is unchanged.
 */
export const MERMAID_GWT_GLOBAL_PATTERN =
  'var d;typeof window<"u"?d=window:typeof f<"u"?d=f:typeof self<"u"&&(d=self);'

export const MERMAID_GWT_GLOBAL_REPLACEMENT =
  'var d;d=typeof globalThis!="undefined"?globalThis:window;'

/**
 * Pin GWT's (ELK's) `$wnd` to `globalThis`.
 *
 * No match throws — when mermaid changes how it is packaged the build has to be told loudly,
 * instead of shipping an artifact that only crashes on Firefox (neither the build nor the
 * Chrome smoke test would notice).
 */
export function patchMermaidGwtGlobal(source: string): string {
  return applyPatch(
    source,
    MERMAID_GWT_GLOBAL_PATTERN,
    MERMAID_GWT_GLOBAL_REPLACEMENT,
    'mermaid gwt global',
  )
}

/**
 * **Why MathJax always crashes inside a Firefox content script, and the fix.**
 *
 * `tex-mml-chtml.js`'s "grab the global object" reads:
 *
 * ```js
 * oi = "undefined" != typeof window ? window
 *    : void 0 !== r.g ? r.g
 *    : "undefined" != typeof globalThis ? globalThis : ni
 * ```
 *
 * **The first branch always applies ⇒ `oi` = `window`.** But in a Firefox content script
 * `window` is the **page's Xray window** while `globalThis` is the **sandbox's own global** —
 * they are not the same object (measured: `globalThis === window` is false).
 *
 * So MathJax writes its API to `window.MathJax` (an Xray expando), while the configuration we
 * pre-set in `content/mathjax.js` sits on `globalThis.MathJax`. The **bare identifier
 * `MathJax`** inside the bundle resolves through the scope chain to the sandbox global — i.e.
 * our configuration object, which has `loader.paths` / `loader.require` and **no
 * `checkVersion`**:
 *
 * ```js
 * MathJax.loader && MathJax.loader.checkVersion("startup", ri, "startup")
 * // TypeError: MathJax.loader.checkVersion is not a function
 * ```
 *
 * Worse, that error happens **in the middle of the injection chain**: Firefox's
 * `executeScript({files})` drops **every remaining file in the same array** when one of them
 * throws, and `/content/main.js` is last ⇒ the content script never runs ⇒ **the page stays
 * plain text with not one word of explanation in the console** (the "enabling mathjax turns
 * the page back into plain text" report).
 *
 * The fix: pin `oi` to `globalThis` — every global write MathJax does lands on the sandbox
 * global, the same object as our configuration and the bare `MathJax` in the bundle. On Chrome
 * `window === globalThis`, so **behaviour is completely unchanged**.
 *
 * No match fails the build — when MathJax changes its spelling the build has to be told
 * loudly.
 */
export const MATHJAX_GLOBAL_PATTERN =
  'oi="undefined"!=typeof window?window:void 0!==r.g?r.g:"undefined"!=typeof globalThis?globalThis:ni'

export const MATHJAX_GLOBAL_REPLACEMENT =
  'oi="undefined"!=typeof globalThis?globalThis:ni'

/** Pin MathJax's global object to `globalThis` (see the note above). No match throws. */
export function patchMathJaxGlobal(source: string): string {
  return applyPatch(source, MATHJAX_GLOBAL_PATTERN, MATHJAX_GLOBAL_REPLACEMENT, 'mathjax global')
}

/** Copy the MathJax body and pin its "global object" to `globalThis`. */
async function buildMathJax(vendorDir: string): Promise<void> {
  const target = join(vendorDir, 'mathjax', 'tex-mml-chtml.js')
  await copyFileTo(pkg('mathjax', 'tex-mml-chtml.js'), target, 'mathjax')
  await writeFile(target, patchMathJaxGlobal(await readFile(target, 'utf8')))
}

/**
 * Copy mermaid and replace the three incompatibilities:
 * the CSP `Function()`, lodash `root`'s `self`, and GWT `$wnd`'s `window`.
 */
async function buildMermaid(vendorDir: string): Promise<void> {
  const target = join(vendorDir, 'mermaid.min.js')
  await copyFileTo(pkg('mermaid', 'dist', 'mermaid.min.js'), target, 'mermaid')
  const patched = patchMermaidGwtGlobal(
    patchMermaidGlobalDetection(patchMermaidCsp(await readFile(target, 'utf8'))),
  )
  await writeFile(target, patched)
}

/**
 * The vendor step: write the third-party artifacts into `vendorDir`.
 *
 * `vendorDir` defaults to `dist/<browser>/vendor`. The parameter exists so a test can build
 * into a **temporary directory**: the vendor step starts by `rm -rf`-ing the whole directory,
 * and the same directory under `dist/` also holds the ui step's `mdc.min.css` / `mdc.min.js` —
 * a test writing there would wipe another step's output (`dist/chrome` would stop being an
 * installable extension after `bun test`).
 */
export async function buildVendor(
  browser: 'chrome' | 'firefox',
  vendorDir: string = resolve(paths.dist, browser, 'vendor'),
): Promise<void> {
  // Clear it first: leftovers from the previous round must not pass for this round's output.
  await rm(vendorDir, {recursive: true, force: true})
  await mkdir(vendorDir, {recursive: true})

  // Third-party artifacts copied as-is.
  await copyFileTo(pkg('mithril', 'mithril.min.js'), join(vendorDir, 'mithril.min.js'), 'mithril')
  await buildMermaid(vendorDir)
  await copyFileTo(pkg('@panzoom', 'panzoom', 'dist', 'panzoom.min.js'), join(vendorDir, 'panzoom.min.js'), 'panzoom')
  await copyFileTo(pkg('bootstrap', 'dist', 'css', 'bootstrap.min.css'), join(vendorDir, 'bootstrap.min.css'), 'bootstrap')
  await copyFileTo(pkg('csso', 'dist', 'csso.js'), join(vendorDir, 'csso.min.js'), 'csso')
  await buildMathJax(vendorDir)
  await copyDirFiles(
    pkg('mathjax', 'input', 'tex', 'extensions'),
    join(vendorDir, 'mathjax', 'extensions'),
    name => name.endsWith('.js'),
    'mathjax extensions',
  )
  // The fonts have to be self-hosted: the extension pages' CSP forbids remote scripts, and
  // fonts are no exception (spec §6.7). Only woff2 is taken.
  await copyDirFiles(
    pkg('@mathjax', 'mathjax-newcm-font', 'chtml', 'woff2'),
    join(vendorDir, 'mathjax', 'fonts'),
    name => name.endsWith('.woff2'),
    'mathjax fonts',
  )
  // The **character data for font variants** (`\mathbb` → double-struck, `\mathcal` →
  // calligraphic, …) lives in `chtml/dynamic/` as well: 40 files, 628K.
  //
  // MathJax fetches them from jsDelivr by default (`loader.paths.fonts` defaults to
  // `https://cdn.jsdelivr.net/npm/@mathjax`) — the extension pages' CSP is
  // `script-src 'self'`, so every remote script is rejected and the formulas would not
  // typeset (the family of problems behind upstream #317). So they must be self-hosted, with
  // the directory structure matching the URL MathJax builds:
  // `<paths.fonts>/mathjax-newcm-font/chtml/dynamic/<file>.js`
  // (when `paths.fonts` is not jsDelivr, MathJax omits the version).
  await copyDirFiles(
    pkg('@mathjax', 'mathjax-newcm-font', 'chtml', 'dynamic'),
    join(vendorDir, 'mathjax', 'fonts', 'mathjax-newcm-font', 'chtml', 'dynamic'),
    name => name.endsWith('.js'),
    'mathjax dynamic font data',
  )
  await copyDirFiles(
    pkg('prismjs', 'components'),
    join(vendorDir, 'prism'),
    name => name.startsWith('prism-') && name.endsWith('.min.js'),
    'prism languages',
  )

  // The Prism core: the prismjs package ships no pre-minified build, so it is minified here.
  //
  // **No autoloader**: its route is dead in the isolated world — it loads languages with
  // `document.createElement('script')`, and in Chrome a script element created that way
  // executes in the **page's main world**, so the language is defined on the page's Prism
  // while ours lives in the isolated world (the real mechanism behind upstream #271). Non-core
  // languages are injected by the **background** with
  // `chrome.scripting.executeScript({files})` instead (see the `prism` branch in
  // `src/background/messages.ts`). Shipping the autoloader would be ~5 KB of dead weight and
  // would make people believe highlighting depends on it.
  await bundleScript(
    pkg('prismjs', 'prism.js'),
    join(vendorDir, 'prism.min.js'),
    'prism core',
    {
      probe: 'typeof Prism !== "undefined" ? Prism : null',
      expect: 'a global `Prism` object',
      stubs: prismStubs(),
    },
  )

  // The Prism theme CSS and the raku grammar.
  for (const theme of PRISM_THEMES) {
    await buildPrismTheme(theme, vendorDir)
  }
  await buildPrismRaku(vendorDir)
  // The dependency map: the background uses it to order the on-demand language injection.
  await buildPrismDeps(vendorDir)

  // The three compiler bundles: the content script only injects the selected one.
  for (const name of ['markdown-it', 'marked', 'remark'] as const) {
    const source = resolve(paths.src, 'content', 'compilers', `${name}.ts`)
    assertExists(source, `compiler ${name} source`)
    const outFile = join(vendorDir, `compiler-${name}.js`)
    await bunBuild(
      [
        '--format', 'iife',
        '--target', 'browser',
        '--minify',
        '--outfile', outFile,
        source,
      ],
      `compiler ${name}`,
    )
    assertExists(outFile, `compiler ${name} output`)
    // Liveness assertion: the artifact must really register the compiler in `mdv.compilers`.
    // Asserting that `mdv` exists is not enough — an empty `mdv.compilers` passes as well.
    assertBundleAlive(
      [{path: outFile, label: `compiler ${name} bundle`}],
      {
        probe: `typeof mdv !== "undefined" && mdv.compilers ? mdv.compilers[${JSON.stringify(name)}] : null`,
        expect: `\`mdv.compilers[${JSON.stringify(name)}]\``,
        stubs: COMPILER_STUBS[name],
      },
      `compiler ${name}`,
    )
  }

  console.log(`[vendor] ${browser}: third-party bundles written to ${vendorDir}/`)
}
