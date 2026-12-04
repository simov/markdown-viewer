import {afterAll, beforeAll, expect, test} from 'bun:test'
import {existsSync} from 'node:fs'
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import vm from 'node:vm'
import {transform} from 'lightningcss'
import {
  buildVendor,
  patchMermaidCsp,
  patchMermaidGlobalDetection,
  patchMermaidGwtGlobal,
  patchMathJaxGlobal,
  prismInjectionOrder,
  prismStubs,
  scanPrismDeps,
} from '../../build/steps/vendor'
import {assertBundleAlive} from '../../build/lib/bundle'
import {paths} from '../../build/lib/paths'

/**
 * The artifacts are written into a **temporary directory** so the shared `dist/` is not touched.
 *
 * The vendor step starts by `rm -rf`-ing the whole vendor directory — and `dist/<browser>/vendor`
 * also holds the ui step's `mdc.min.css` / `mdc.min.js`. A test writing there would wipe another
 * step's output, and after `bun test` `dist/chrome` would no longer be an installable extension
 * (the popup and options pages would 404 on mdc).
 */
let tmp = ''
let vendorDir = ''

// The artifacts are the common precondition of every assertion, so build them once.
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'mdv-vendor-'))
  vendorDir = join(tmp, 'vendor')
  await buildVendor('chrome', vendorDir)
})

afterAll(async () => {
  await rm(tmp, {recursive: true, force: true})
})

/**
 * Really evaluate the artifact inside a fake window and return that window.
 *
 * It has to be **actually evaluated** — checking that the file exists, or that it contains some
 * string, cannot catch "the bundle was produced but the module body never executed" (the artifact
 * loads and `window.Prism` is never set, while the build says nothing).
 *
 * The sandbox: window / document / self / location / Element all shadow the real globals through
 * parameters. Element is what prism's own file-highlight plugin touches while loading (it patches
 * Element.prototype.matches).
 */
function evaluateInFakeWindow(code: string): Record<string, unknown> {
  const doc = {
    currentScript: null,
    readyState: 'complete',
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
  }
  class FakeElement {}
  ;(FakeElement.prototype as unknown as {matches: () => boolean}).matches = () => false
  const win: Record<string, unknown> = {
    document: doc,
    location: {href: 'https://example.com/'},
    setTimeout() {},
    requestAnimationFrame() {},
  }
  win.window = win
  win.self = win
  // The end of prism.js assigns Prism onto the real global (`global.Prism = Prism`), which would
  // pollute the whole test process — wipe it right after evaluating, and assert only on the Prism
  // that lives on this fake window.
  const leaked = (globalThis as any).Prism
  try {
    new Function('window', 'document', 'self', 'location', 'Element', code)(
      win,
      doc,
      win,
      win.location,
      FakeElement,
    )
  } finally {
    if (leaked === undefined) delete (globalThis as any).Prism
    else (globalThis as any).Prism = leaked
  }
  return win
}

test('buildVendor produces every third-party artifact', async () => {
  for (const file of [
    'mithril.min.js',
    'prism.min.js',
    'prism.min.css',
    'prism-okaidia.min.css',
    'mermaid.min.js',
    'panzoom.min.js',
    'mathjax/tex-mml-chtml.js',
    'bootstrap.min.css',
    'csso.min.js',
    'compiler-markdown-it.js',
    'compiler-marked.js',
    'compiler-remark.js',
    'prism/prism-raku.min.js',
  ]) {
    expect(existsSync(join(vendorDir, file))).toBe(true)
  }

  const fonts = await readdir(join(vendorDir, 'mathjax', 'fonts'))
  expect(fonts.filter(name => name.endsWith('.woff2')).length).toBeGreaterThan(0)

  const extensions = await readdir(join(vendorDir, 'mathjax', 'extensions'))
  expect(extensions.filter(name => name.endsWith('.js')).length).toBeGreaterThan(0)

  const languages = await readdir(join(vendorDir, 'prism'))
  expect(languages.filter(name => name.startsWith('prism-') && name.endsWith('.min.js')).length).toBeGreaterThan(0)
})

test("Prism's autoloader is no longer bundled (its route is dead in the isolated world)", async () => {
  // The autoloader loads languages with `document.createElement('script')` internally — in Chrome a
  // script element created that way executes in the **page's main world**, so the language never
  // reaches our Prism in the isolated world. Non-core languages are injected into the isolated world
  // by the background with `executeScript({files})` (the mechanism behind upstream #271).
  // So the autoloader is ~5KB of dead weight and should no longer be packaged.
  expect(existsSync(join(vendorDir, 'prism-autoloader.min.js'))).toBe(false)
})

test('the Prism theme CSS has the page-overriding declarations stripped', async () => {
  const prism = await readFile(join(vendorDir, 'prism.min.css'), 'utf8')
  for (const literal of ['background:0 0;', 'background:#f5f2f0', 'background:#ffffff80', 'border-radius:.3em', 'padding:1em;', 'margin:.5em 0;']) {
    expect(prism).not.toContain(literal)
  }
  // Stripping declarations must not hollow out the stylesheet.
  expect(prism).toContain('code[class*=language-]')

  const okaidia = await readFile(join(vendorDir, 'prism-okaidia.min.css'), 'utf8')
  for (const literal of ['background:0 0;', 'background:#272822', 'border-radius:.3em', 'padding:1em;', 'margin:.5em 0;']) {
    expect(okaidia).not.toContain(literal)
  }
  expect(okaidia).toContain('code[class*=language-]')
})

test("the light Prism theme's half-transparent token background is stripped in lightningcss's output shape", async () => {
  // The literals in the list are the **minifier's output shape**: Prism's source says hsla(...,.5),
  // csso minified that to rgba(255,255,255,.5) (the old script replaced that literal), and
  // lightningcss minifies it to #ffffff80. The literal follows the minifier.
  const source = await readFile(resolve(paths.root, 'node_modules', 'prismjs', 'themes', 'prism.css'), 'utf8')
  expect(source).toContain('hsla(0, 0%, 100%, .5)')
  const minified = transform({filename: 'prism.css', code: Buffer.from(source), minify: true}).code.toString()
  // The minifier's output really contains it — so the artifact must not.
  expect(minified).toContain('background:#ffffff80')

  const prism = await readFile(join(vendorDir, 'prism.min.css'), 'utf8')
  expect(prism).not.toContain('background:#ffffff80')
  // Stripping a declaration must not delete the whole rule.
  expect(prism).toContain('.token.operator')

  // okaidia's output never had this half-transparent background — it must not be caught in the
  // crossfire, and its own token colours have to stay intact.
  const okaidiaSource = await readFile(resolve(paths.root, 'node_modules', 'prismjs', 'themes', 'prism-okaidia.css'), 'utf8')
  const okaidiaMinified = transform({filename: 'prism-okaidia.css', code: Buffer.from(okaidiaSource), minify: true}).code.toString()
  expect(okaidiaMinified).not.toContain('background:#ffffff80')
  const okaidia = await readFile(join(vendorDir, 'prism-okaidia.min.css'), 'utf8')
  expect(okaidia).toContain('color:#f92672')
})

test('prism-raku is a self-contained perl alias', async () => {
  const raku = await readFile(join(vendorDir, 'prism', 'prism-raku.min.js'), 'utf8')
  const perl = await readFile(resolve(paths.root, 'node_modules', 'prismjs', 'components', 'prism-perl.min.js'), 'utf8')
  // The perl grammar itself has to be in there: raku cannot rely on the autoloader to resolve its
  // dependencies.
  expect(raku.startsWith(perl)).toBe(true)
  expect(raku).toContain('Prism.languages.raku=Prism.languages.rakumod=Prism.languages.perl;')
})

test('the autoloader artifact is no longer packaged', async () => {
  // The old assertion was "the autoloader artifact keeps languages_path" — but that artifact was
  // never injected at all (`Prism.plugins.autoloader` is undefined), so the assigned value had no
  // receiver. Now it is not even bundled.
  expect(existsSync(join(vendorDir, 'prism-autoloader.min.js'))).toBe(false)
})

test('the mermaid CSP patch replaces Function("return this")', async () => {
  const mermaid = await readFile(join(vendorDir, 'mermaid.min.js'), 'utf8')
  // Not one occurrence may remain: Firefox's extension CSP forbids the Function() constructor, and
  // evaluating it is a hard failure (the whole extension stops working on Firefox).
  expect(mermaid).not.toContain('Function("return this")')
  expect(mermaid).not.toMatch(/Function\(\s*["']return this["']\s*\)/)
  // The replacement really is in the artifact.
  expect(mermaid).toContain('(() => globalThis)()')
  // The patched artifact must still be valid JS (scanned with esbuild, which is cheaper than
  // evaluating it with new Function).
  expect(() => new Bun.Transpiler({loader: 'js'}).scan(mermaid)).not.toThrow()
})

test('the mermaid patch keeps the same semantics and replaces every occurrence', () => {
  // Same semantics: it returned the global object before, and it returns the global object now.
  expect((() => globalThis)()).toBe(Function('return this')())
  // As many occurrences as there are, not just the first one.
  const patched = patchMermaidCsp('a=Function("return this")();b=Function("return this")();')
  expect(patched).toBe('a=(() => globalThis)();b=(() => globalThis)();')
})

test('the mermaid patch fails when it matches nothing', () => {
  // When mermaid changes its spelling the build has to fail loudly — it must not quietly leave a CSP
  // hazard that breaks the whole extension on Firefox.
  expect(() => patchMermaidCsp('var x = 1;')).toThrow(/mermaid csp/)
})

test("a guard is added to mermaid's self check: without a function self.Math.max, self is not used", () => {
  const source =
    'a=typeof self=="object"&&self&&self.Object===Object&&self;' +
    'b=typeof self=="object"&&self&&self.Object===Object&&self;'
  const patched = patchMermaidGlobalDetection(source)
  // Both occurrences were replaced (not just the first)
  expect(patched.split('&&typeof self.Math=="object"').length - 1).toBe(2)
  // The guard hangs off the original check: `self` is still a candidate, but it has to pass a
  // Math.max check first
  expect(patched).toContain(
    'typeof self=="object"&&self&&self.Object===Object&&self' +
      '&&typeof self.Math=="object"&&typeof self.Math.max=="function"',
  )
})

test("the mermaid self-check patch fails when it matches nothing", () => {
  expect(() => patchMermaidGlobalDetection('var x = 1;')).toThrow(/mermaid global detection/)
})

test('the mermaid in the artifact already carries the self-check patch', async () => {
  const code = await readFile(join(vendorDir, 'mermaid.min.js'), 'utf8')
  expect(code).toContain('&&typeof self.Math.max=="function"')
  // All three places that grab the global object were patched
  expect(code.split('&&typeof self.Math=="object"').length - 1).toBe(3)
})

test("mermaid's GWT (ELK) $wnd is pinned to globalThis", () => {
  // The artifact literally reads:
  // `var d;typeof window<"u"?d=window:typeof f<"u"?d=f:typeof self<"u"&&(d=self);`
  // In a Firefox content script `window` is the Xray window, so `window.Math.max` is not visible →
  // `d.Math.max is not a function`. That chain has nothing to do with lodash's `root`.
  const source = 'x();var d;typeof window<"u"?d=window:typeof f<"u"?d=f:typeof self<"u"&&(d=self);var g;'
  const patched = patchMermaidGwtGlobal(source)
  expect(patched).toBe('x();var d;d=typeof globalThis!="undefined"?globalThis:window;var g;')
  // After the patch `d` is still an object (not undefined) — otherwise the error becomes
  // "Cannot read properties of undefined (reading 'Math')", which is harder to trace.
  expect(patched).toContain('var d;d=')
})

test('the mermaid GWT $wnd patch fails when it matches nothing', () => {
  // When mermaid changes how it is packaged this must fail loudly: the bug **only shows up on
  // Firefox**, so neither the build nor the Chrome smoke test would notice.
  expect(() => patchMermaidGwtGlobal('var x = 1;')).toThrow(/mermaid gwt global/)
})

test('the mermaid in the artifact no longer has GWT window decision', async () => {
  const code = await readFile(join(vendorDir, 'mermaid.min.js'), 'utf8')
  // Not one occurrence may remain: one left behind is an artifact that always crashes on Firefox.
  expect(code).not.toContain('typeof window<"u"?d=window')
  expect(code).toContain('var d;d=typeof globalThis!="undefined"?globalThis:window;')
  // The patched artifact is still valid JS.
  expect(() => new Bun.Transpiler({loader: 'js'}).scan(code)).not.toThrow()
})

test("MathJax's global object is pinned to globalThis", () => {
  // The artifact literally reads: `oi="undefined"!=typeof window?window:…` — the first branch always
  // applies, so `oi` = `window`. In a Firefox content script `window` is the Xray page window and
  // `globalThis` is the sandbox global, so they are not the same object: MathJax writes its API to
  // `window.MathJax` while our configuration sits on `globalThis.MathJax`, and the bare `MathJax`
  // inside the bundle resolves to the configuration copy →
  // `MathJax.loader.checkVersion is not a function`.
  const source =
    'x();oi="undefined"!=typeof window?window:void 0!==r.g?r.g:"undefined"!=typeof globalThis?globalThis:ni;y();'
  const patched = patchMathJaxGlobal(source)
  expect(patched).toBe('x();oi="undefined"!=typeof globalThis?globalThis:ni;y();')
})

test('the MathJax global patch fails when it matches nothing', () => {
  expect(() => patchMathJaxGlobal('var x = 1;')).toThrow(/mathjax global/)
})

test('the MathJax in the artifact no longer prefers window', async () => {
  const code = await readFile(join(vendorDir, 'mathjax', 'tex-mml-chtml.js'), 'utf8')
  expect(code).not.toContain('oi="undefined"!=typeof window?window')
  expect(code).toContain('oi="undefined"!=typeof globalThis?globalThis:ni')
})

test('prism.min.js really sets window.Prism once loaded', async () => {
  const code = await readFile(join(vendorDir, 'prism.min.js'), 'utf8')
  const win = evaluateInFakeWindow(code)

  expect((win as any).Prism).toBeDefined()
  expect((win as any).Prism.languages.markup).toBeDefined()
  expect((win as any).Prism.languages.javascript).toBeDefined()
  expect((win as any).Prism.languages.css).toBeDefined()
  expect((win as any).Prism.languages.clike).toBeDefined()
  // util is part of Prism's core — its presence shows the whole core ran, not just some fragment
  // being evaluated.
  expect(typeof (win as any).Prism.util.encode).toBe('function')
})

test('the three compiler bundles each register on globalThis.mdv.compilers', async () => {
  // remark's dependency chain has a module-level document.createElement (for entity decoding), so a
  // minimal DOM stub is provided here. The compiler bundles are only loaded in the content script,
  // where there is a real document.
  const scope = globalThis as any
  const originalDocument = scope.document
  scope.document = {createElement: () => ({innerHTML: '', textContent: ''})}
  try {
    for (const name of ['markdown-it', 'marked', 'remark']) {
      delete scope.mdv
      const code = await readFile(join(vendorDir, `compiler-${name}.js`), 'utf8')
      new Function(code)()
      expect(scope.mdv?.compilers?.[name]).toBeDefined()
      expect(typeof scope.mdv.compilers[name].create).toBe('function')
    }
  } finally {
    delete scope.mdv
    if (originalDocument === undefined) delete scope.document
    else scope.document = originalDocument
  }
})

test('the liveness assertion catches a dead bundle (module body never executed)', async () => {
  // The real failure shape: a CommonJS entry bundled directly by `bun build --format iife` wraps the
  // module body in a lazy thunk that is **never called** — the artifact evaluates, throws nothing,
  // but `window.Prism` is never set and the build says nothing.
  //
  // This is exactly what build/steps/vendor.ts avoids by wrapping the entry in ESM.
  //
  // The artifact is written to a temporary directory, not into dist/ — a test's temporary file must
  // not stay in the artifact directory pretending to be build output (the build clears
  // dist/<browser> each time, but that is not a guarantee a test should rely on).
  const tmp = await mkdtemp(join(tmpdir(), 'mdv-dead-bundle-'))
  const deadFile = join(tmp, 'dead-prism.js')
  try {
    const proc = Bun.spawn(
      [
        process.execPath,
        'build',
        resolve(paths.root, 'node_modules', 'prismjs', 'prism.js'),
        '--format', 'iife',
        '--target', 'browser',
        '--minify',
        '--outfile',
        deadFile,
      ],
      {stdout: 'pipe', stderr: 'pipe'},
    )
    expect(await proc.exited).toBe(0)

    // First confirm this artifact really is "dead": it evaluates, but sets no global.
    const code = await readFile(deadFile, 'utf8')
    const win = evaluateInFakeWindow(code)
    expect((win as any).Prism).toBeUndefined()

    // The liveness assertion must therefore fail — and the message has to say which artifact, what
    // was expected and what was actually found.
    let message = ''
    try {
      assertBundleAlive(
        [{path: deadFile, label: 'dead prism bundle'}],
        {probe: 'typeof Prism !== "undefined" ? Prism : null', expect: 'a global `Prism` object'},
        'prism core',
      )
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toContain('prism core')
    expect(message).toContain('a global `Prism` object')
    expect(message).toContain('bundle is dead')
  } finally {
    await rm(tmp, {recursive: true, force: true})
  }
})

test('the liveness assertion passes a live bundle and states the actual value', async () => {
  // A live artifact must not be killed by mistake — otherwise the assertion is just noise.
  const prism = join(vendorDir, 'prism.min.js')
  expect(() =>
    assertBundleAlive(
      [{path: prism, label: 'prism core bundle'}],
      {probe: 'typeof Prism !== "undefined" ? Prism : null', expect: 'a global `Prism` object'},
      'prism core',
    ),
  ).not.toThrow()

  // When probing for something unobtainable, the message has to show "what was actually found".
  let message = ''
  try {
    assertBundleAlive(
      [{path: prism, label: 'prism core bundle'}],
      {probe: 'null', expect: 'nothing at all'},
      'prism core',
    )
  } catch (err) {
    message = (err as Error).message
  }
  expect(message).toContain('prism core')
  expect(message).toContain('nothing at all')
  expect(message).toContain('got null')
})

test('the liveness assertion: the Prism core is alive on its own', async () => {
  // This assertion used to test "the autoloader needs the Prism core to run first". The autoloader is
  // no longer packaged (its route is dead in the isolated world), so only the core is left — and it
  // has to be alive by itself.
  const core = join(vendorDir, 'prism.min.js')
  assertBundleAlive(
    [{path: core, label: 'prism core bundle'}],
    {probe: 'typeof Prism !== "undefined" ? Prism : null', expect: 'a global `Prism` object'},
    'prism core',
  )
  const ctx: any = {...prismStubs()}
  vm.createContext(ctx)
  vm.runInContext('globalThis.window = globalThis', ctx)
  vm.runInContext(await readFile(core, 'utf8'), ctx)
  expect(typeof ctx.Prism?.util?.encode).toBe('function')
})

test('the compiler bundle liveness assertions cover each one own registration key', async () => {
  // Asserting that `mdv` exists is not enough — an empty `mdv.compilers` passes as well. Each
  // compiler bundle has to register successfully on its own key.
  for (const name of ['markdown-it', 'marked', 'remark']) {
    const bundle = join(vendorDir, `compiler-${name}.js`)
    expect(() =>
      assertBundleAlive(
        [{path: bundle, label: `compiler ${name} bundle`}],
        {
          probe: `typeof mdv !== "undefined" && mdv.compilers ? mdv.compilers[${JSON.stringify(name)}] : null`,
          expect: `\`mdv.compilers[${JSON.stringify(name)}]\``,
          stubs:
            name === 'remark'
              ? {document: {createElement: () => ({innerHTML: '', textContent: ''})}}
              : {},
        },
        `compiler ${name}`,
      ),
    ).not.toThrow()
  }
})

test('vendor produces the Prism dependency map prism-deps.json', async () => {
  // The dependency map the background uses to inject non-core languages on demand (the real
  // mechanism behind upstream #271: the autoloader's <script> executes in the page's main world and
  // never reaches Prism in the isolated world).
  const target = join(vendorDir, 'prism-deps.json')
  expect(existsSync(target)).toBe(true)

  const json = JSON.parse(await readFile(target, 'utf8'))

  // Languages in the core bundle do not need injecting again.
  expect(json.core).toEqual(['markup', 'css', 'clike', 'javascript'])
  expect(json.deps.javascript).toEqual([])
  expect(json.deps.markup).toEqual([])

  // Dependencies first, the language itself last.
  expect(json.deps.cpp).toEqual(['c', 'cpp'])
  expect(json.deps.c).toEqual(['c'])
  expect(json.deps.python).toEqual(['python'])
  // javadoclike / haskell / turtle are a few that really need extra injection.
  expect(json.deps.javadoc).toEqual(['javadoclike', 'javadoc'])
  expect(json.deps.haskell).toEqual(['haskell'])
  expect(json.deps.turtle).toEqual(['turtle'])

  // Every language in the map must really have a file — otherwise the background would inject a file
  // that does not exist.
  const languages = await readdir(join(vendorDir, 'prism'))
  for (const language of Object.keys(json.deps)) {
    expect(languages).toContain(`prism-${language}.min.js`)
  }

  // **The reverse has to hold too**: every shipped grammar file must be reachable from the table.
  // raku is generated at build time (upstream has no raku), so a table built from node_modules alone
  // would never include it — the runtime would treat it as an unknown language and skip it, and the
  // #271 fix would only be half done.
  const shipped = languages
    .filter((name) => name.startsWith('prism-') && name.endsWith('.min.js'))
    .map((name) => name.slice('prism-'.length, -'.min.js'.length))
  for (const language of shipped) {
    expect(Object.keys(json.deps)).toContain(language)
  }
  // raku is in the table and has no dependencies (it is a self-contained perl).
  expect(json.deps.raku).toEqual(['raku'])
})

test("the Prism dependency scan knows extend's first argument is the language being extended", () => {
  const deps = scanPrismDeps([
    {language: 'clike', code: 'Prism.languages.clike={};'},
    // c extends clike; cpp extends c.
    {language: 'c', code: 'Prism.languages.c=Prism.languages.extend("clike",{a:1});'},
    {language: 'cpp', code: 'Prism.languages.cpp=Prism.languages.extend("c",{b:2});'},
    // Once a component is wrapped in an IIFE the receiver is renamed — the match cannot rely on
    // `Prism.` alone.
    {language: 'arduino', code: '!function(e){e.languages.arduino=e.languages.extend("cpp",{})}(Prism);'},
    // The referenced grammar token name (inside) is not a language — it has to be dropped.
    {language: 'weird', code: 'Prism.languages.weird=Prism.languages.extend("inside",{});'},
  ])

  expect(deps.c).toEqual(['clike'])
  expect(deps.cpp).toEqual(['c'])
  expect(deps.arduino).toEqual(['cpp'])
  expect(deps.weird).toEqual([])
})

test('the Prism injection order: dependencies always first, core languages removed', () => {
  const order = prismInjectionOrder(
    {cpp: ['c'], c: ['clike'], python: [], clike: [], javascript: []},
    ['markup', 'css', 'clike', 'javascript'],
  )

  // c depends on clike, but clike is in the core bundle — no injection needed.
  expect(order.c).toEqual(['c'])
  // cpp depends on c: c has to come before cpp.
  expect(order.cpp).toEqual(['c', 'cpp'])
  expect(order.python).toEqual(['python'])
  expect(order.clike).toEqual([])
})
