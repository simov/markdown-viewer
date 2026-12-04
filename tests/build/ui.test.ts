import {beforeAll, expect, test} from 'bun:test'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {paths} from '../../build/lib/paths'

/**
 * **Contract** tests for the ui step (MDC).
 *
 * Upgrading MDC from 0.37 to 14 kept the **class names** (`MDCRipple` / `MDCTabBar` /
 * `MDCTextField`) but changed the **package names and the DOM structure**. Two things are
 * pinned here:
 *
 * 1. the dependencies are exact-version v14, and `@material/tabs` (frozen at 2.x) is not
 *    among them;
 * 2. the options and popup templates satisfy the selectors the v14 components **actually
 *    query** — those selectors are not hard-coded in the test, they are read out of each
 *    package's `constants.js` (under node_modules/@material), so if MDC changes a selector
 *    this test goes red.
 *
 * The old contract's class names (@material/tabs@0.37.1 / @material/switch@0.36.1) must not
 * survive: v14's styles do not contain them at all, and the page would degrade into bare
 * native controls.
 *
 * The artifacts themselves (mdc.min.css / mdc.min.js and the liveness assertion on the global
 * `mdc`) are covered by "the ui step produces …" in tests/build/manifest.test.ts — buildUi
 * already runs there, so it does not need to run again here.
 */

/** The packages whose versions must be pinned in the dependency manifest. */
const MDC_V14: Record<string, string> = {
  '@material/button': '14.0.0',
  '@material/ripple': '14.0.0',
  '@material/switch': '14.0.0',
  '@material/tab': '14.0.0',
  '@material/tab-bar': '14.0.0',
  '@material/tab-indicator': '14.0.0',
  '@material/tab-scroller': '14.0.0',
  '@material/textfield': '14.0.0',
}

/**
 * The class names from the 0.37 era. These classes **no longer exist** in v14 — keeping them
 * drops the controls back to the browser's default appearance.
 */
const LEGACY_CLASSES = [
  '.mdc-switch__native-control',
  '.mdc-switch__background',
  '.mdc-switch__knob',
  '.mdc-tab-bar__indicator',
]

/**
 * Read the selectors the v14 components actually query out of the installed packages.
 *
 * These constants are what the components `querySelector` at runtime — if the template lacks
 * any of them, the component throws while being constructed (or simply does not work).
 */
async function readSelectors(): Promise<string[]> {
  const files: Record<string, string[]> = {
    '@material/tab-bar/constants.js': ['TAB_SELECTOR', 'TAB_SCROLLER_SELECTOR'],
    '@material/tab/constants.js': ['CONTENT_SELECTOR', 'TAB_INDICATOR_SELECTOR'],
    '@material/tab-scroller/constants.js': ['AREA_SELECTOR', 'CONTENT_SELECTOR'],
    '@material/tab-indicator/constants.js': ['CONTENT_SELECTOR'],
  }
  const selectors: string[] = []
  for (const [file, keys] of Object.entries(files)) {
    const source = await readFile(resolve(paths.nodeModules, file), 'utf8')
    for (const key of keys) {
      const match = new RegExp(key + ':\\s*[\'"]([^\'"]+)[\'"]').exec(source)
      if (!match) throw new Error(`cannot read ${key} from ${file}`)
      selectors.push(match[1])
    }
  }
  return selectors
}

/**
 * Strip the comments — mentioning a class name inside a comment does not count.
 *
 * Without this, a single line saying "v14 uses .mdc-tab-scroller" would feed the assertion and
 * the test would stay green even with a genuinely broken template (a false green).
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

let pkg: any
let mjs: string
let scss: string
let popupJs: string
let originsJs: string

beforeAll(async () => {
  pkg = JSON.parse(await readFile(resolve(paths.root, 'package.json'), 'utf8'))
  mjs = await readFile(resolve(paths.src, 'ui', 'mdc.mjs'), 'utf8')
  scss = await readFile(resolve(paths.src, 'ui', 'mdc.scss'), 'utf8')
  popupJs = stripComments(await readFile(resolve(paths.root, 'popup', 'index.js'), 'utf8'))
  originsJs = stripComments(await readFile(resolve(paths.root, 'options', 'origins.js'), 'utf8'))
})

test('R1: the MDC dependencies are all exact-version v14, and @material/tabs is not among them', () => {
  const deps = {...pkg.dependencies, ...pkg.devDependencies}
  for (const [name, version] of Object.entries(MDC_V14)) {
    expect(deps[name]).toBe(version)
  }
  // Exact versions: no ^ / ~ / latest / ranges.
  for (const name of Object.keys(MDC_V14)) {
    expect(deps[name]).not.toMatch(/[\^~]|latest|\s/)
  }
  // @material/tabs is frozen at 2.x: keeping it drags in the 0.x era @material/dom.
  expect(deps['@material/tabs']).toBeUndefined()
  // bootstrap / mithril are outside this upgrade.
  expect(deps['bootstrap']).toBe('5.3.9')
  expect(deps['mithril']).toBe('2.3.8')
})

test('R2: MDCTabBar is imported from @material/tab-bar, and the global key is still tabs', () => {
  expect(mjs).toContain("from '@material/tab-bar'")
  expect(mjs).not.toContain("from '@material/tabs'")
  // `bun build --format iife` exports nothing — the global has to be assigned explicitly.
  expect(mjs).toContain('globalThis.mdc =')
  // The old UI's JS writes mdc.tabs.MDCTabBar — the key must not change.
  expect(mjs).toMatch(/tabs:\s*\{MDCTabBar\}/)
  expect(popupJs).toContain('mdc.tabs.MDCTabBar')
})

test('R3: the scss uses v14 import paths, with the theme variables before the @imports', () => {
  expect(scss).toContain('@import "@material/tab-bar/mdc-tab-bar"')
  expect(scss).not.toContain('@material/tabs/mdc-tabs')
  // v14 split the tab bar into four packages: bar / scroller / tab / indicator.
  expect(scss).toContain('@import "@material/tab-scroller/mdc-tab-scroller"')
  expect(scss).toContain('@import "@material/tab/mdc-tab"')
  expect(scss).toContain('@import "@material/tab-indicator/mdc-tab-indicator"')
  // The v14 switch no longer has an mdc-switch.scss entry point.
  expect(scss).toContain('@import "@material/switch/styles"')

  // The first **real** @import statement (an @import mentioned in a comment does not count).
  const firstImport = scss.search(/^@import/m)
  const primary = scss.indexOf('$mdc-theme-primary')
  const secondary = scss.indexOf('$mdc-theme-secondary')
  const background = scss.indexOf('$mdc-theme-background')
  expect(firstImport).toBeGreaterThan(-1)
  expect(primary).toBeGreaterThan(-1)
  expect(primary).toBeLessThan(firstImport)
  expect(secondary).toBeLessThan(firstImport)
  expect(background).toBeLessThan(firstImport)
})

test('R5: the popup and options templates satisfy the selectors MDC v14 actually queries', async () => {
  const selectors = await readSelectors()
  // The selectors look like '.mdc-xxx' and the template writes 'm(".mdc-xxx")'.
  // It has to be the **class name on its own**: '.mdc-tab' must not be satisfied by
  // '.mdc-tab__content'.
  for (const selector of selectors) {
    const cls = selector.replace(/^\./, '')
    const token = new RegExp('(^|[\\s\'".])' + cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])')
    // test() rather than toMatch(): a failure then only names the missing class instead of
    // dumping the whole template.
    expect({selector, present: token.test(popupJs)}).toEqual({selector, present: true})
  }
  // Not one of the 0.37 class names may survive — v14's styles do not contain them.
  for (const cls of LEGACY_CLASSES) {
    expect(popupJs).not.toContain(cls)
    expect(originsJs).not.toContain(cls)
  }
  // The options page only has switches and text fields.
  expect(originsJs).toContain('.mdc-switch__handle')
  expect(originsJs).toContain('.mdc-switch__track')
})

test('R5: v14 MDCTabBar has no activeTabIndex any more, switching tabs goes through activateTab()', () => {
  // The old API does not exist in v14: assigning to it does not error, it just does nothing
  // (a silent degradation).
  expect(popupJs).not.toMatch(/\.activeTabIndex\s*=/)
  expect(popupJs).toContain('activateTab(')
})
