/**
 * The shared namespace of the content scripts (`globalThis.mdv`).
 *
 * The namespace is the **only** cross-bundle mutable state: compiler bundles register
 * into `mdv.compilers`, feature bundles into `mdv.features`, and `main.js` fills
 * `mdv.state` / `mdv.render` / `mdv.update`.
 *
 * The injection order is "compiler bundle → content bundle" — the compiler creates the
 * namespace first and `main.js` arrives later. So `ensureNamespace()` must **fill in
 * missing keys**, not merely create the object when it is entirely absent: as soon as
 * any path creates a namespace without `features`, a later
 * `mdv.features.mathjax = …` throws a TypeError.
 *
 * This module **must not hold module-level mutable state**: everything mutable hangs
 * off the returned object.
 */
import type {Compiler} from '../types/compiler'
import {themeSpecs} from '../shared/theme-specs'

export type {Compiler}

/** A compiler factory: each of the three compiler modules registers one. */
export type CompilerFactory = {
  create(options: Record<string, unknown>): Compiler
}

/** Light/dark mode of a theme. `auto` means "the theme ships a dark variant, decided by the system preference". */
export type ThemeColor = 'light' | 'dark' | 'auto'

/** The resolved mode (`auto` already expanded from the system preference). */
export type ResolvedColor = 'light' | 'dark'

/**
 * The content script state.
 *
 * Comes from the boot message plus the runtime fields the content script maintains
 * itself (`markdown` / `html` / `toc`). The index signature holds the per-compiler
 * options — the option block is keyed by the compiler name (`state['markdown-it']`).
 */
export type MdvState = {
  /** Theme name (`custom` is the user's own theme). */
  theme: string
  /** Whether to show the raw markdown. */
  raw: boolean
  /** Display options of the theme (width, …). */
  themes: Record<string, unknown>
  /** Content switches (syntax / mermaid / mathjax / toc / emoji / autoreload). */
  content: Record<string, boolean>
  /** The selected compiler. */
  compiler: string
  /** CSS and colour scheme of the custom theme. */
  custom: {theme?: string; color?: string}
  /** Icon name. */
  icon: string
  /** The current markdown source (frontmatter already stripped). */
  markdown: string
  /** The compiled HTML. */
  html: string
  /** The HTML of the table of contents. */
  toc: string
  /** Per-compiler options, keyed by compiler name. */
  [key: string]: unknown
}

/** The namespace. */
export type MdvNamespace = {
  /** Compiler factories, keyed by compiler name. */
  compilers: Record<string, CompilerFactory>
  /** Feature modules, keyed by feature name. */
  features: Record<string, MdvFeature>
  /** Current state (only after boot). */
  state: MdvState | null
  /**
   * Re-render the view and re-apply the features (**without recompiling**).
   *
   * Changing the theme / width / raw view goes through here — the markdown did not
   * change.
   */
  render(): void | Promise<void>
  /**
   * The content changed: recompile → re-render the view + re-apply the features.
   *
   * Autoreload takes this path when it notices the file changed.
   */
  update(): void | Promise<void>
  /**
   * The shared boot promise — **cross-injection dedup**.
   *
   * It must hang off the namespace (`globalThis.mdv`), not a module-level variable:
   * every `executeScript({files})` **re-evaluates the whole bundle**, so module-level
   * variables are reset and only things on `globalThis` survive between injections.
   *
   * The background injects on both `loading` and `complete` (on Firefox an injection
   * at `loading` often does not land on the new document, see
   * `src/background/detect.ts`), so `main.js` really can run twice in one document.
   * The second run would `boot()` and `mount()` again and replace the rendered
   * content with **a state that has no `html` yet** → a blank page.
   */
  boot?: Promise<void>
  /** Whether the message listener is already attached (also needs cross-injection dedup, or one message is handled twice). */
  listening?: boolean
}

/**
 * The context handed to a feature module.
 *
 * `update` distinguishes "first render" from "a later update": only the first render
 * jumps to the anchor in `location.hash`; an update keeps the user's current position.
 */
export type MdvContext = {
  state: MdvState
  mdv: MdvNamespace
  update: boolean
}

/** The feature module contract. */
export type MdvFeature = {
  init(ctx: MdvContext): void | Promise<void>
}

/**
 * Get (creating it if needed) the global namespace.
 *
 * Whichever key is missing gets filled in — **not** "only create the object when it is
 * entirely absent". The compiler bundles use an inline
 * `globalThis.mdv ??= {compilers: {}, features: {}}`, which only creates both keys
 * when the object is missing altogether; as soon as the namespace exists without
 * `features`, a later `mdv.features.x = …` is a TypeError.
 *
 * Existing members are never replaced: the `compilers` the compiler bundles registered
 * must survive.
 */
export function ensureNamespace(): MdvNamespace {
  const scope = globalThis as unknown as {mdv?: Partial<MdvNamespace>}
  let mdv = scope.mdv
  if (!mdv) {
    mdv = {}
    scope.mdv = mdv as MdvNamespace
  }
  if (!mdv.compilers) mdv.compilers = {}
  if (!mdv.features) mdv.features = {}
  if (mdv.state === undefined) mdv.state = null
  if (typeof mdv.render !== 'function') mdv.render = () => {}
  if (typeof mdv.update !== 'function') mdv.update = () => {}
  return mdv as MdvNamespace
}

/**
 * Register a feature module.
 *
 * Feature bundles call this at **module top level** — that makes "the bundle was
 * loaded" the single guarantee that "the feature is available", instead of relying on
 * a caller remembering to call it at the right moment.
 */
export function registerFeature(name: string, feature: MdvFeature): void {
  ensureNamespace().features[name] = feature
}

/**
 * The light/dark mode of the current theme.
 *
 * The theme name → mode mapping comes from `src/shared/theme-specs.ts` (the same data
 * the old `content/index.js` kept in `state._themes`). The `custom` theme takes its
 * colour from the user's settings.
 */
export function themeColor(state: MdvState): ThemeColor {
  if (state.theme === 'custom') {
    const color = state.custom?.color
    return color === 'dark' || color === 'light' ? color : 'auto'
  }
  const spec = themeSpecs[state.theme]
  return spec ? spec.color : 'light'
}

/**
 * Does the system prefer dark mode?
 *
 * Only a content script can read `matchMedia` — expanding `auto` has to happen here.
 * Without `matchMedia` (the build-time liveness sandbox, unit tests) light is assumed.
 */
export function prefersDark(): boolean {
  const media = (globalThis as {matchMedia?: (query: string) => {matches: boolean}}).matchMedia
  if (typeof media !== 'function') return false
  return media('(prefers-color-scheme: dark)').matches
}

/**
 * The resolved light/dark mode.
 *
 * The `dark` parameter is for callers that already asked the system preference — there
 * is no point in asking twice on one page, and the two answers could differ.
 */
export function resolveColor(state: MdvState, dark?: boolean): ResolvedColor {
  const color = themeColor(state)
  if (color !== 'auto') return color
  return (dark ?? prefersDark()) ? 'dark' : 'light'
}
