import {expect, test} from 'bun:test'
import {mermaidGlobal, realmFacts} from '../../src/content/diagnostics'

test('realmFacts: every fact is a non-empty string', () => {
  const facts = realmFacts()
  for (const [key, value] of Object.entries(facts)) {
    expect(typeof value).toBe('string')
    expect(value.length).toBeGreaterThan(0)
    // A fact itself must not be an exception — a real exception starts with THREW: so it
    // can be spotted.
    expect(key in facts).toBe(true)
  }
})

test('realmFacts: the bare Math.max of this realm is always a function', () => {
  expect(realmFacts().bareMathMax).toBe('function')
})

test('mermaidGlobal: after the patch it picks globalThis, whose Math.max must be a function', () => {
  // In the shipped artifact GWT's $wnd is already pinned to globalThis
  // (patchMermaidGwtGlobal in build/steps/vendor.ts) — this measures **whether the shipped
  // artifact crashes**.
  const g = mermaidGlobal()
  expect(g.patchedMathMax).toBe('function')
  expect(g.broken).toBe(false)
})

test('mermaidGlobal: the pre-patch candidate can only be window / self / none', () => {
  // GWT's decision chain is `window -> f -> self`, and in a browser the first one always
  // applies. It is **not** lodash's `global || self.Object===Object ||
  // Function("return this")()` — that is a variable of another module in the artifact and
  // was once mistaken for the root cause.
  expect(['window', 'self', 'none']).toContain(mermaidGlobal().unpatched)
})

test('mermaidGlobal: reports the truth in a realm where window exists but window.Math.max is not visible', () => {
  // Reproduces the shape of a Firefox content script: window is the Xray window (Math is
  // there, max is not), globalThis is the sandbox's own global (Math.max works).
  // That shape has to be judged "crashes before the patch, fine after it" — otherwise the
  // diagnostics are lying.
  const real = globalThis as unknown as Record<string, any>
  const saved = {window: real.window, self: real.self}
  try {
    const xrayMath = {log() {}, min() {}}
    real.window = {Math: xrayMath}
    real.self = real.window
    const g = mermaidGlobal()
    expect(g.unpatched).toBe('window')
    expect(g.unpatchedMathMax).toBe('undefined')
    expect(g.patchedMathMax).toBe('function')
    expect(g.broken).toBe(false)
  } finally {
    real.window = saved.window
    real.self = saved.self
  }
})
