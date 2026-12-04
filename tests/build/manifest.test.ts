/**
 * Tests for manifest validation, the ui artifacts and the injection-chain self-check.
 *
 * Four groups:
 *
 * 1. the **seven assertions** from the brief — against the **source** manifest files in the
 *    repository;
 * 2. the R1–R5 supplementary assertions (Firefox lists only the entry file,
 *    `strict_min_version`, `version`, `webRequest`);
 * 3. the assertions **really do fail** — break the manifest and the build has to fail.
 *    A validation that passes silently is no validation;
 * 4. the injection-chain self-check — really evaluating those four artifacts and asserting
 *    **specific key names**.
 */
import {beforeAll, expect, test} from 'bun:test'
import {existsSync, readFileSync} from 'node:fs'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import vm from 'node:vm'
import {unzipSync} from 'fflate'
import {assertManifest, buildManifest} from '../../build/steps/manifest'
import {assertInjectionChain, buildContent} from '../../build/steps/content'
import {buildVendor} from '../../build/steps/vendor'
import {buildBackground} from '../../build/steps/background'
import {buildThemes} from '../../build/steps/themes'
import {buildUi} from '../../build/steps/ui'
import {buildPackage} from '../../build/steps/package'
import {paths} from '../../build/lib/paths'

const chromeManifest = JSON.parse(readFileSync(resolve(paths.root, 'manifest.chrome.json'), 'utf8'))
const firefoxManifest = JSON.parse(readFileSync(resolve(paths.root, 'manifest.firefox.json'), 'utf8'))

const distChrome = resolve(paths.dist, 'chrome')
const vendorDir = resolve(distChrome, 'vendor')
const contentDir = resolve(distChrome, 'content')

// ---------------------------------------------------------------------------
// 1. The seven assertions (against the source manifest files)
// ---------------------------------------------------------------------------

test('the chrome manifest uses service_worker', () => {
  expect(chromeManifest.background.service_worker).toBe('/background/index.js')
  // Before Chrome 121, the presence of background.scripts makes Chrome MV3 **refuse to load the
  // whole extension**.
  expect(chromeManifest.background.scripts).toBeUndefined()
})

test('the chrome manifest declares the module type', () => {
  expect(chromeManifest.background.type).toBe('module')
})

test('the chrome manifest has no webRequest permission', () => {
  expect(chromeManifest.permissions ?? []).not.toContain('webRequest')
  expect(chromeManifest.optional_permissions ?? []).not.toContain('webRequest')
})

test('the firefox manifest uses scripts', () => {
  expect(Array.isArray(firefoxManifest.background.scripts)).toBe(true)
  // Firefox MV3 does not support background.service_worker (MDN BCD: false).
  expect(firefoxManifest.background.service_worker).toBeUndefined()
})

test('the firefox manifest declares the module type', () => {
  expect(firefoxManifest.background.type).toBe('module')
})

test('the firefox manifest has a gecko id', () => {
  expect(firefoxManifest.browser_specific_settings.gecko.id).toBe('markdown-viewer@outofindex.com')
})

test('both manifests declare web_accessible_resources', () => {
  for (const manifest of [chromeManifest, firefoxManifest]) {
    expect(Array.isArray(manifest.web_accessible_resources)).toBe(true)
    expect(manifest.web_accessible_resources.length).toBeGreaterThan(0)
  }
})

// ---------------------------------------------------------------------------
// 2. The R1–R5 supplementary assertions
// ---------------------------------------------------------------------------

test('the firefox background.scripts lists only the entry file', () => {
  // The other modules are pulled in through ESM imports — the old manifest's long list is gone.
  expect(firefoxManifest.background.scripts).toEqual(['/background/index.js'])
})

test('the firefox strict_min_version is 121.0', () => {
  // Before 121 a Firefox MV3 background page never started at all.
  expect(firefoxManifest.browser_specific_settings.gecko.strict_min_version).toBe('121.0')
})

test('the chrome minimum_chrome_version is 120', () => {
  // The CHANGELOG says "Chrome 120 or newer" — the manifest has to say so too.
  // 120 is not arbitrary: `optional_host_permissions` is a Chrome 120 key.
  expect(chromeManifest.minimum_chrome_version).toBe('120')
})

test('firefox does not declare minimum_chrome_version (it does not understand the key)', () => {
  expect(firefoxManifest.minimum_chrome_version).toBeUndefined()
})

test('both manifests carry version 6.0', () => {
  expect(chromeManifest.version).toBe('6.0')
  expect(firefoxManifest.version).toBe('6.0')
})

test("firefox's optional_permissions keeps *://*/ but has no webRequest", () => {
  expect(firefoxManifest.optional_permissions).toContain('*://*/')
  expect(firefoxManifest.optional_permissions).not.toContain('webRequest')
})

// ---------------------------------------------------------------------------
// 3. The assertions really do fail — a validation that passes silently is no
//    validation
// ---------------------------------------------------------------------------

/** One "break the manifest" counter-example. */
type Broken = {
  label: string
  browser: 'chrome' | 'firefox'
  mutate: (manifest: Record<string, any>) => void
  expect: RegExp
}

const BROKEN: Broken[] = [
  {
    label: 'chrome is missing background.service_worker',
    browser: 'chrome',
    mutate: m => {
      delete m.background.service_worker
    },
    expect: /service_worker/,
  },
  {
    label: 'chrome has background.scripts',
    browser: 'chrome',
    mutate: m => {
      m.background.scripts = ['/background/index.js']
    },
    expect: /background\.scripts/,
  },
  {
    label: "chrome's background.type is not module",
    browser: 'chrome',
    mutate: m => {
      m.background.type = 'classic'
    },
    expect: /background\.type/,
  },
  {
    label: 'chrome has webRequest in permissions',
    browser: 'chrome',
    mutate: m => {
      m.permissions = ['storage', 'webRequest']
    },
    expect: /webRequest/,
  },
  {
    label: 'chrome has webRequest in optional_permissions',
    browser: 'chrome',
    mutate: m => {
      m.optional_permissions = ['webRequest']
    },
    expect: /webRequest/,
  },
  {
    label: 'firefox is missing background.scripts',
    browser: 'firefox',
    mutate: m => {
      delete m.background.scripts
    },
    expect: /background\.scripts/,
  },
  {
    label: 'firefox background.scripts lists the old long set',
    browser: 'firefox',
    mutate: m => {
      m.background.scripts.push('/vendor/markdown-it.min.js')
    },
    expect: /background\.scripts/,
  },
  {
    label: 'firefox has background.service_worker',
    browser: 'firefox',
    mutate: m => {
      m.background.service_worker = '/background/index.js'
    },
    expect: /service_worker/,
  },
  {
    label: "firefox's background.type is not module",
    browser: 'firefox',
    mutate: m => {
      m.background.type = 'classic'
    },
    expect: /background\.type/,
  },
  {
    label: "firefox's gecko id is wrong",
    browser: 'firefox',
    mutate: m => {
      m.browser_specific_settings.gecko.id = 'someone@example.com'
    },
    expect: /gecko\.id/,
  },
  {
    label: "firefox's strict_min_version is not 121.0",
    browser: 'firefox',
    mutate: m => {
      m.browser_specific_settings.gecko.strict_min_version = '110.0'
    },
    expect: /strict_min_version/,
  },
  {
    label: "chrome's minimum_chrome_version is wrong",
    browser: 'chrome',
    mutate: m => {
      m.minimum_chrome_version = '110'
    },
    expect: /minimum_chrome_version/,
  },
  {
    label: 'chrome is missing minimum_chrome_version',
    browser: 'chrome',
    mutate: m => {
      delete m.minimum_chrome_version
    },
    expect: /minimum_chrome_version/,
  },
  {
    label: 'firefox has minimum_chrome_version',
    browser: 'firefox',
    mutate: m => {
      m.minimum_chrome_version = '120'
    },
    expect: /minimum_chrome_version/,
  },
  {
    label: 'version is not 6.0',
    browser: 'chrome',
    mutate: m => {
      m.version = '5.3'
    },
    expect: /version/,
  },
  {
    label: 'web_accessible_resources is empty',
    browser: 'chrome',
    mutate: m => {
      m.web_accessible_resources = []
    },
    expect: /web_accessible_resources/,
  },
  {
    label: 'manifest_version is not 3',
    browser: 'chrome',
    mutate: m => {
      m.manifest_version = 2
    },
    expect: /manifest_version/,
  },
  {
    label: 'permissions is not an array',
    browser: 'chrome',
    mutate: m => {
      m.permissions = 'webRequest'
    },
    expect: /permissions/,
  },
  {
    label: 'optional_permissions contains a non-string',
    browser: 'firefox',
    mutate: m => {
      m.optional_permissions = ['*://*/', 42]
    },
    expect: /optional_permissions/,
  },
]

for (const broken of BROKEN) {
  test(`manifest validation rejects: ${broken.label}`, () => {
    const manifest = JSON.parse(JSON.stringify(broken.browser === 'chrome' ? chromeManifest : firefoxManifest))
    broken.mutate(manifest)
    expect(() => assertManifest(manifest, broken.browser)).toThrow(broken.expect)
  })
}

test('a manifest that was not broken passes', () => {
  expect(() => assertManifest(chromeManifest, 'chrome')).not.toThrow()
  expect(() => assertManifest(firefoxManifest, 'firefox')).not.toThrow()
})

test('buildManifest writes the validated manifest into dist', async () => {
  await buildManifest('chrome')
  await buildManifest('firefox')
  for (const browser of ['chrome', 'firefox']) {
    const written = resolve(paths.dist, browser, 'manifest.json')
    expect(existsSync(written)).toBe(true)
    const parsed = JSON.parse(readFileSync(written, 'utf8'))
    expect(() => assertManifest(parsed, browser as 'chrome' | 'firefox')).not.toThrow()
  }
})

test('buildManifest fails the build on a validation failure, and writes no manifest.json', async () => {
  // This proves the **validation is really wired into the build step**: testing assertManifest
  // alone is not enough — the assertion function could be fine while nobody calls it, and the
  // build would still package a broken manifest.
  const dir = await mkdtemp(join(tmpdir(), 'mdv-manifest-'))
  try {
    // A Chrome MV3 manifest with background.scripts: before Chrome 121 that makes the browser
    // **refuse to load the whole extension**.
    const bad = {
      ...chromeManifest,
      background: {
        service_worker: '/background/index.js',
        scripts: ['/background/index.js'],
        type: 'module',
      },
    }
    const source = join(dir, 'manifest.chrome.json')
    await writeFile(source, JSON.stringify(bad))
    const target = join(dir, 'dist', 'chrome')

    // Validation fails -> the build fails.
    await expect(buildManifest('chrome', source, target)).rejects.toThrow(/background\.scripts/)
    // A failure must produce no artifact — a half-finished manifest would be packaged.
    expect(existsSync(resolve(target, 'manifest.json'))).toBe(false)
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})

// ---------------------------------------------------------------------------
// 4. The injection-chain self-check
// ---------------------------------------------------------------------------

beforeAll(async () => {
  // The artifacts are the common precondition of every assertion; build whichever step is
  // missing.
  if (!existsSync(resolve(vendorDir, 'compiler-markdown-it.js'))) {
    await buildVendor('chrome')
  }
  if (!existsSync(resolve(contentDir, 'main.js'))) {
    await buildContent('chrome')
  }
})

/** Evaluate the artifacts in a sandbox and return that sandbox's global. */
function evaluate(...files: string[]): Record<string, unknown> {
  const context: Record<string, unknown> = {
    console: {log() {}, warn() {}, error() {}},
    // remark's dependency chain calls document.createElement at module top level.
    document: {createElement: () => ({innerHTML: '', textContent: ''})},
  }
  vm.createContext(context)
  vm.runInContext('globalThis.window = globalThis', context)
  for (const file of files) {
    vm.runInContext(readFileSync(file, 'utf8'), context, {filename: file})
  }
  return context
}

test('the three compiler bundles register their own key names on mdv.compilers', () => {
  const context = evaluate(
    resolve(vendorDir, 'compiler-markdown-it.js'),
    resolve(vendorDir, 'compiler-marked.js'),
    resolve(vendorDir, 'compiler-remark.js'),
    resolve(contentDir, 'main.js'),
  )
  const mdv = context.mdv as Record<string, any>
  expect(mdv).toBeDefined()
  expect(Object.keys(mdv.compilers).sort()).toEqual(['markdown-it', 'marked', 'remark'])
  expect(typeof mdv.render).toBe('function')
  expect(typeof mdv.update).toBe('function')
})

test('the injection-chain self-check passes', () => {
  expect(() => assertInjectionChain(contentDir, vendorDir)).not.toThrow()
})

/** A fake compiler bundle that only registers one name. */
function fakeCompiler(name: string): string {
  return (
    'globalThis.mdv = globalThis.mdv || {compilers: {}, features: {}};\n' +
    `globalThis.mdv.compilers[${JSON.stringify(name)}] = {create: function () { return {}}};\n`
  )
}

/** A fake main.js that only attaches render / update. */
const FAKE_MAIN =
  'globalThis.mdv = globalThis.mdv || {compilers: {}, features: {}};\n' +
  'globalThis.mdv.render = function () {};\n' +
  'globalThis.mdv.update = function () {};\n'

test('the injection-chain self-check must fail when a compiler registers the wrong name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mdv-injection-'))
  try {
    const fakeContent = join(dir, 'content')
    const fakeVendor = join(dir, 'vendor')
    await mkdir(fakeContent, {recursive: true})
    await mkdir(fakeVendor, {recursive: true})
    await writeFile(join(fakeVendor, 'compiler-markdown-it.js'), fakeCompiler('markdown-it'))
    // Registered under the wrong name — asserting only "mdv exists" would never notice this.
    await writeFile(join(fakeVendor, 'compiler-marked.js'), fakeCompiler('marked-typo'))
    await writeFile(join(fakeVendor, 'compiler-remark.js'), fakeCompiler('remark'))
    await writeFile(join(fakeContent, 'main.js'), FAKE_MAIN)
    expect(() => assertInjectionChain(fakeContent, fakeVendor)).toThrow(
      /injection self-check: compiler marked/,
    )
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})

test('buildContent runs the injection-chain self-check: a broken compiler bundle must fail the build', async () => {
  // This proves the **self-check is really wired into the build step**: testing
  // assertInjectionChain alone is not enough — the helper could be fine while nobody calls it,
  // and the §6.13 self-check would quietly stop running.
  const marked = resolve(vendorDir, 'compiler-marked.js')
  const original = readFileSync(marked, 'utf8')
  try {
    // Install a compiler bundle that "loads, throws nothing, yet registers the wrong name".
    await writeFile(
      marked,
      'globalThis.mdv = globalThis.mdv || {compilers: {}, features: {}};\n' +
        'globalThis.mdv.compilers["marked-typo"] = {create: function () { return {} }};\n',
    )
    await expect(buildContent('chrome')).rejects.toThrow(
      /injection self-check: compiler marked/,
    )
  } finally {
    // Put the real compiler bundle back — other tests need it.
    await writeFile(marked, original)
  }
})

// ---------------------------------------------------------------------------
// 5. The ui and package steps
// ---------------------------------------------------------------------------

test('the ui step produces mdc.min.css and mdc.min.js, and the js assigns the global mdc', async () => {
  await buildUi('chrome')
  const css = join(vendorDir, 'mdc.min.css')
  const js = join(vendorDir, 'mdc.min.js')
  expect(existsSync(css)).toBe(true)
  expect(existsSync(js)).toBe(true)
  const style = readFileSync(css, 'utf8')
  expect(style.length).toBeGreaterThan(0)
  // The artifact carries MDC v14 classes, not the 0.37 ones — the 0.37 classes do not exist at all
  // in v14's styles (v14 split the tab into bar/scroller/tab/indicator and replaced the switch
  // with track/handle/ripple).
  for (const cls of ['.mdc-tab-scroller', '.mdc-tab__content', '.mdc-tab-indicator', '.mdc-switch__handle']) {
    expect(style).toContain(cls)
  }
  for (const cls of ['.mdc-switch__native-control', '.mdc-switch__background', '.mdc-switch__knob', '.mdc-tab-bar__indicator']) {
    expect(style).not.toContain(cls)
  }
  // `bun build --format iife` exports nothing — the artifact has to assign the global mdc itself.
  const mdc = evaluate(js).mdc as Record<string, any>
  expect(typeof mdc.ripple.MDCRipple).toBe('function')
  expect(typeof mdc.tabs.MDCTabBar).toBe('function')
  expect(typeof mdc.textfield.MDCTextField).toBe('function')
}, 60000)

test('the package step: static assets go into the artifact and into the zip', async () => {
  // Fill in whatever is missing — the package step asserts that nothing is absent.
  if (!existsSync(resolve(distChrome, 'background', 'index.js'))) {
    await buildBackground('chrome')
  }
  if (!existsSync(resolve(distChrome, 'themes', 'github.css'))) {
    await buildThemes('chrome')
  }
  await buildPackage('chrome')

  expect(existsSync(resolve(distChrome, 'icons'))).toBe(true)
  expect(existsSync(resolve(distChrome, 'options', 'index.html'))).toBe(true)
  expect(existsSync(resolve(distChrome, 'popup', 'index.html'))).toBe(true)
  // The licence text ships with the package — people who unpack it (in-house builds, GitHub
  // releases) have to get it.
  expect(existsSync(resolve(distChrome, 'LICENSE'))).toBe(true)

  const zip = resolve(paths.root, 'markdown-viewer-chrome.zip')
  expect(existsSync(zip)).toBe(true)
  const entries = Object.keys(unzipSync(new Uint8Array(readFileSync(zip))))
  for (const name of [
    'manifest.json',
    'background/index.js',
    'content/main.js',
    'options/index.html',
    'popup/index.html',
    'icons/default/16x16.png',
    'LICENSE',
  ]) {
    expect(entries).toContain(name)
  }
})
