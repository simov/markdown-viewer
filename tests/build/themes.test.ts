import {beforeAll, expect, test} from 'bun:test'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {transform} from 'lightningcss'
import {
  assertThemeSources,
  buildThemeCss,
  buildThemes,
  CLEANRMD_SOURCES,
  findCleanrmdCache,
  GITHUB_SOURCES,
} from '../../build/steps/themes'
import {themeSpecs} from '../../src/shared/theme-specs'
import {paths} from '../../build/lib/paths'

const chromeDir = resolve(paths.dist, 'chrome', 'themes')
const firefoxDir = resolve(paths.dist, 'firefox', 'themes')

// The artifacts are the common precondition of every assertion, so build them once.
beforeAll(async () => {
  // Clear first: leftovers from the previous round must not pass for this round's output —
  // otherwise the step could do nothing at all and last round's files would satisfy every
  // assertion.
  await rm(chromeDir, {recursive: true, force: true})
  await buildThemes('chrome')
})

test('produces all 35 theme CSS files, no more and no fewer', async () => {
  const files = (await readdir(chromeDir)).sort()
  const expected = Object.values(themeSpecs)
    .map(spec => spec.file)
    .sort()
  expect(files).toEqual(expected)
  expect(files.length).toBe(35)
  // Four representative artifacts: two from npm, two from cleanrmd.
  for (const file of ['github.css', 'github-dark.css', 'awsm.css', 'mini.css']) {
    expect(existsSync(join(chromeDir, file))).toBe(true)
  }
})

test('every theme CSS is non-empty and parseable', async () => {
  for (const spec of Object.values(themeSpecs)) {
    const css = await readFile(join(chromeDir, spec.file), 'utf8')
    expect(css.length).toBeGreaterThan(0)
    expect(css).toContain('{')
    // The patches must not have broken the stylesheet — parsing it again surfaces a syntax
    // error right here.
    expect(() =>
      transform({filename: spec.file, code: Buffer.from(css), minify: false}),
    ).not.toThrow()
  }
})

test('github / github-dark come from npm, the other 33 from cleanrmd', () => {
  expect(Object.keys(GITHUB_SOURCES).sort()).toEqual(['github', 'github-dark'])
  expect(Object.keys(CLEANRMD_SOURCES).length).toBe(33)
  // The two tables together are exactly the theme list, no more and no fewer.
  expect(Object.keys(GITHUB_SOURCES).length + Object.keys(CLEANRMD_SOURCES).length).toBe(35)
})

test('the mapping tables match themeSpecs in both directions', () => {
  expect(() => assertThemeSources(themeSpecs, GITHUB_SOURCES, CLEANRMD_SOURCES)).not.toThrow()
})

test('the assertion really fails when the mapping does not line up', () => {
  // One missing: in the theme list but not in the mapping.
  const withoutMini = {...CLEANRMD_SOURCES}
  delete withoutMini.mini
  expect(() => assertThemeSources(themeSpecs, GITHUB_SOURCES, withoutMini)).toThrow(
    /theme source mapping/,
  )
  // One extra: in the mapping but not in the theme list.
  expect(() =>
    assertThemeSources(themeSpecs, {...GITHUB_SOURCES, extra: 'x.css'}, CLEANRMD_SOURCES),
  ).toThrow(/theme source mapping/)
  // The same theme appears once in each table.
  expect(() =>
    assertThemeSources(themeSpecs, GITHUB_SOURCES, {...CLEANRMD_SOURCES, github: 'github/awsm.css'}),
  ).toThrow(/theme source mapping/)
  // The key lines up but the path is empty — the same as no mapping at all.
  expect(() =>
    assertThemeSources(themeSpecs, GITHUB_SOURCES, {...CLEANRMD_SOURCES, mini: undefined as any}),
  ).toThrow(/no path/)
  // Two themes write the same output file name — a silent overwrite.
  expect(() =>
    assertThemeSources(
      {...themeSpecs, twin: themeSpecs.mini},
      GITHUB_SOURCES,
      {...CLEANRMD_SOURCES, twin: 'twin/twin.css'},
    ),
  ).toThrow(/duplicated/)
})

test("mini's two patches use lightningcss's output shape", async () => {
  const mini = await readFile(join(chromeDir, 'mini.css'), 'utf8')
  // The old script hard-coded `*,html` / `*,h5` from csso's output — those two literals occur
  // 0 times in lightningcss's output (csso merged rules with identical declarations).
  expect(mini).not.toContain('*,html')
  expect(mini).not.toContain('*,h5')
  // lightningcss does not merge, so the output has two separate rules: `html,*` and
  // `*{font-size:1rem}`.
  expect(mini).not.toContain('html,*')
  expect(mini).not.toContain('*{font-size:1rem}')
  // Both rules are there after narrowing to body.
  expect(mini).toContain('body{font-size:1rem}')
  expect(mini).toContain('h5{font-size:1rem}')
})

test('latex and simple had scroll-behavior:smooth removed', async () => {
  for (const name of ['latex.css', 'simple.css']) {
    const css = await readFile(join(chromeDir, name), 'utf8')
    expect(css).not.toContain('scroll-behavior:smooth')
  }
})

test('the github themes point the anchor icon at the extension anchor.svg', async () => {
  for (const name of ['github.css', 'github-dark.css']) {
    const css = await readFile(join(chromeDir, name), 'utf8')
    // The original data URIs must all be replaced.
    expect(css).not.toContain('url("data:')
    // Both -webkit-mask-image and mask-image have to point inside the extension.
    const hits = css.split('chrome-extension://__MSG_@@extension_id__/content/anchor.svg').length - 1
    expect(hits).toBe(2)
  }
})

test('the firefox artifact uses the moz-extension:// prefix', async () => {
  await rm(firefoxDir, {recursive: true, force: true})
  await buildThemes('firefox')
  const github = await readFile(join(firefoxDir, 'github.css'), 'utf8')
  expect(github).toContain('moz-extension://__MSG_@@extension_id__/content/anchor.svg')
  expect(github).not.toContain('chrome-extension://')
  // The parts of the theme CSS unrelated to the browser are the same on both sides.
  const mini = await readFile(join(firefoxDir, 'mini.css'), 'utf8')
  expect(mini).toContain('body{font-size:1rem}')
})

/**
 * An **independent** copy of theme name → cleanrmd source path.
 *
 * The two-way assertion only compares theme names, not paths — a typo pointing `sakura` at
 * `sakura-vader`'s path would satisfy every assertion (the file does exist), pass all tests,
 * and then **ship the wrong theme**. This table pins every path down.
 */
const EXPECTED_CLEANRMD_SOURCES: Record<string, string> = {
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

test('every path in the mapping is pinned', () => {
  expect(CLEANRMD_SOURCES).toEqual(EXPECTED_CLEANRMD_SOURCES)
  expect(GITHUB_SOURCES).toEqual({
    github: 'github-markdown-light.css',
    'github-dark': 'github-markdown-dark.css',
  })
})

test('sakura and sakura-vader are not crossed over', async () => {
  // The light sakura and the dark sakura-vader have completely different palettes — a wrong
  // path shows up right here.
  const sakura = await readFile(join(chromeDir, 'sakura.css'), 'utf8')
  expect(sakura).toContain('#4a4a4a')
  expect(sakura).not.toContain('#d9d8dc')

  const vader = await readFile(join(chromeDir, 'sakura-vader.css'), 'utf8')
  expect(vader).toContain('#d9d8dc')
  expect(vader).not.toContain('#4a4a4a')
})

test('a CSS syntax error in a non-modest theme fails the build (not a warning)', () => {
  // One extra closing brace: lightningcss's strict mode errors outright.
  const broken = 'body{color:red}}'
  for (const name of ['github', 'github-dark', 'sakura', 'mini', 'latex', 'simple']) {
    let message = ''
    try {
      buildThemeCss(name, broken, 'chrome')
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toContain(`theme ${name}`)
    expect(message.length).toBeGreaterThan(0)
  }
  // modest is the **only** theme allowed error recovery: its source has two misplaced
  // @imports (remote Google Fonts) that strict mode rejects; the old csso pipeline dropped
  // them as well.
  expect(() => buildThemeCss('modest', broken, 'chrome')).not.toThrow()
})

test('the cleanrmd cache is searched upwards from the repository root, nearest first', async () => {
  const base = await mkdtemp(join(tmpdir(), 'mdv-cache-'))
  try {
    // Both levels have a cache: the nearer one wins.
    await mkdir(join(base, '.cache', 'cleanrmd-v0.2.0'), {recursive: true})
    await mkdir(join(base, 'a', '.cache', 'cleanrmd-v0.2.0'), {recursive: true})
    const inner = join(base, 'a', 'b')
    await mkdir(inner, {recursive: true})
    expect(findCleanrmdCache(inner)).toBe(join(base, 'a', '.cache', 'cleanrmd-v0.2.0'))
    expect(findCleanrmdCache(base)).toBe(join(base, '.cache', 'cleanrmd-v0.2.0'))
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})

test('the cleanrmd cache the build uses can be found', () => {
  // After a build there has to be a findable cache (which is why a sandboxed build does not
  // clone over the network again).
  //
  // `findCleanrmdCache` checks the starting directory **first and then walks upwards**, so the
  // one under the repository root wins over the one in the parent directory — when the
  // repository has its own cache, that is the one to use.
  const cache = findCleanrmdCache(paths.root)
  expect(cache).not.toBeNull()
  expect(existsSync(cache as string)).toBe(true)
  expect(cache).toBe(join(paths.root, '.cache', 'cleanrmd-v0.2.0'))
})
