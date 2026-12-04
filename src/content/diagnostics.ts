/**
 * Runtime facts for debugging (the important log lines).
 *
 * ## Why this file exists
 *
 * For a problem like "mermaid throws `d.Math.max is not a function` on Firefox" the
 * error message alone does not explain **why** — the `d` in it is a minified internal
 * name.
 *
 * ## What `d` actually is (verified — do not restate it any other way)
 *
 * `d` is **GWT's `$wnd`** (the ELK layout engine). In the mermaid 12 build the GWT
 * bootstrap is
 *
 * ```js
 * var d; typeof window<"u" ? d=window : typeof f<"u" ? d=f : typeof self<"u" && (d=self);
 * ```
 *
 * In a browser the first branch always wins ⇒ **`d` = `window`**, and `d.Math.max` is
 * called 800+ times.
 *
 * **In a Firefox content script `window` is the page's Xray window**: `window.Math`
 * is reachable but its own property `max` is not visible ⇒ `d.Math.max` is undefined
 * ⇒ the error. Chrome's isolated world has its own set of built-ins, so
 * `window.Math.max` works there ⇒ only Firefox crashes.
 *
 * The build replaces that whole branch with `globalThis` (see `patchMermaidGwtGlobal`
 * in `build/steps/vendor.ts`), so **the shipped artifact uses `globalThis`** — which
 * is what `mermaidGlobal()` below measures.
 *
 * ⚠️ This used to measure lodash's `root` chain
 * (`global || self.Object===Object || Function("return this")()`) — that is a variable
 * of **another module** in the build (70 KB away from GWT's `d`) and has nothing to do
 * with this error. Measuring the wrong object is worse than not measuring: it prints
 * "(ok)" while mermaid still crashes.
 *
 * These facts are **only accurate when measured in the user's browser**, so they are
 * printed here — turning debugging from guessing into looking.
 */

/** The value of one fact (stringified, or the exception text). */
export type Fact = string

/** Facts about the runtime environment. */
export type RealmFacts = {
  /** `self === window`? */
  selfIsWindow: Fact
  /** `self.Object === Object`? — the branch in lodash's `root` check. */
  selfObjectIsObject: Fact
  /** `typeof global` — usually undefined in a browser. */
  typeofGlobal: Fact
  /** `globalThis === window`? false means `globalThis` is the sandbox's own global. */
  globalThisIsWindow: Fact
  /** `typeof globalThis.Math.max` — **what GWT picks after the patch; must be a function**. */
  globalThisMathMax: Fact
  /** `typeof self.Math.max` — undefined through Xray. */
  selfMathMax: Fact
  /** `typeof window.Math.max` — **what GWT picked before the patch**; undefined in the Firefox sandbox. */
  windowMathMax: Fact
  /** `typeof Math.max` (the realm's bare `Math`). */
  bareMathMax: Fact
  /** The page origin. */
  origin: Fact
}

/** Evaluate one fact: never throws, records the exception text instead. */
function fact(fn: () => unknown): Fact {
  try {
    const v = fn()
    return v === undefined ? 'undefined' : String(v)
  } catch (err) {
    return 'THREW:' + ((err as Error)?.message ?? String(err))
  }
}

/**
 * Collect the facts about the runtime environment.
 *
 * A pure function (it only reads globals, changes nothing) — so it is unit testable.
 */
export function realmFacts(): RealmFacts {
  const g = globalThis as unknown as Record<string, any>
  return {
    selfIsWindow: fact(() => g.self === g.window),
    selfObjectIsObject: fact(() => g.self?.Object === Object),
    typeofGlobal: fact(() => typeof g.global),
    globalThisIsWindow: fact(() => g.globalThis === g.window),
    globalThisMathMax: fact(() => typeof g.globalThis?.Math?.max),
    selfMathMax: fact(() => typeof g.self?.Math?.max),
    windowMathMax: fact(() => typeof g.window?.Math?.max),
    bareMathMax: fact(() => typeof Math.max),
    origin: fact(() => g.location?.origin),
  }
}

/** What GWT's global-object lookup inside mermaid resolves to. */
export type MermaidGlobal = {
  /**
   * Which object GWT picked **before the patch** — always `window` in a browser.
   * Kept to explain "why it crashed"; the shipped artifact no longer takes this path.
   */
  unpatched: 'window' | 'self' | 'none'
  /** `Math.max` on that object — anything but a function means it crashes. */
  unpatchedMathMax: Fact
  /** `globalThis.Math.max` **after the patch** (the shipped artifact). */
  patchedMathMax: Fact
  /** Whether the shipped artifact would crash (based on `patchedMathMax` alone). */
  broken: boolean
}

/**
 * Mirror GWT's decision order inside mermaid to work out which object its `$wnd`
 * would pick.
 *
 * The order (verbatim from the build):
 *
 * ```js
 * var d; typeof window<"u" ? d=window : typeof f<"u" ? d=f : typeof self<"u" && (d=self);
 * ```
 *
 * The third candidate `f` is the parameter browserify passes in, which is never
 * reachable in a browser, so only `window` / `self` / neither are distinguished here.
 */
export function mermaidGlobal(): MermaidGlobal {
  const g = globalThis as unknown as Record<string, any>
  const hasWindow = typeof g.window !== 'undefined'
  const hasSelf = typeof g.self !== 'undefined'
  const unpatched = hasWindow ? 'window' : hasSelf ? 'self' : 'none'
  const target: any = hasWindow ? g.window : hasSelf ? g.self : undefined
  const unpatchedMathMax = fact(() => typeof target?.Math?.max)
  const patchedMathMax = fact(() => typeof g.globalThis?.Math?.max)
  return {
    unpatched,
    unpatchedMathMax,
    patchedMathMax,
    broken: patchedMathMax !== 'function',
  }
}

/** Already printed once at startup — do not flood the console again. */
let startupLogged = false

/**
 * Print the facts to the console.
 *
 * With `once` only the first call prints (used on page load, so every page does not
 * print a screenful).
 */
export function reportRealm(label: string, once = false): {facts: RealmFacts; mermaid: MermaidGlobal} {
  const facts = realmFacts()
  const mermaid = mermaidGlobal()
  if (once && startupLogged) return {facts, mermaid}
  startupLogged = true
  console.info('[markdown-viewer] environment (' + label + '): ', facts)
  console.info(
    '[markdown-viewer] mermaid GWT: before the patch it picked "' +
      mermaid.unpatched +
      '" ($wnd.Math.max = ' +
      mermaid.unpatchedMathMax +
      '), after the patch it picks globalThis (Math.max = ' +
      mermaid.patchedMathMax +
      ')' +
      (mermaid.broken ? '  <- **this is why mermaid crashed**' : ' (ok)'),
  )
  return {facts, mermaid}
}
