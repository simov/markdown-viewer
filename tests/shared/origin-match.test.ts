import {expect, test} from 'bun:test'
import {matchOrigin, matchesContentType, type OriginConfig} from '../../src/shared/origin-match'
import {compileMatch} from '../../src/shared/origin-match'
import {NEW_DEFAULT_MATCH} from '../../src/shared/storage-migrations'

// A basic configuration: the match accepts any path, so the first four cases focus on origin
// matching itself; the three after that cover the match field (how a custom match behaves).
const cfg: OriginConfig = {header: true, path: true, match: '/'}

test('an exact origin matches', () => {
  expect(matchOrigin({'https://example.com': cfg}, 'https://example.com/a.md')).toBe(cfg)
})

test('a protocol wildcard matches', () => {
  expect(matchOrigin({'*://example.com': cfg}, 'http://example.com/a.md')).toBe(cfg)
})

test('a subdomain wildcard matches', () => {
  expect(matchOrigin({'https://*.example.com': cfg}, 'https://sub.example.com/a.md')).toBe(cfg)
})

test('*://* matches everything', () => {
  expect(matchOrigin({'*://*': cfg}, 'http://any.test/x')).toBe(cfg)
})

test('an unregistered origin does not match', () => {
  expect(matchOrigin({}, 'https://example.com/a.md')).toBeUndefined()
})

test('a custom match that does not match the path does not hit', () => {
  const origins = {'https://example.com': {...cfg, match: '\\.md$'}}
  expect(matchOrigin(origins, 'https://example.com/a.txt')).toBeUndefined()
})

test('a custom match that does match hits', () => {
  const origins = {'https://example.com': {...cfg, match: '\\.md$'}}
  expect(matchOrigin(origins, 'https://example.com/a.md')).toBe(origins['https://example.com'])
})

test('a user-written match stays case sensitive', () => {
  const origins = {'https://example.com': {...cfg, match: '\\.md$'}}
  expect(matchOrigin(origins, 'https://example.com/A.MD')).toBeUndefined()
})

test('matchesContentType decides by content-type when header is true', () => {
  expect(matchesContentType(cfg, 'text/markdown')).toBe(true)
  expect(matchesContentType(cfg, 'text/x-markdown')).toBe(true)
  expect(matchesContentType(cfg, 'text/plain')).toBe(true)
  expect(matchesContentType(cfg, 'text/html')).toBe(false)
})

test('matchesContentType is always true when header is false', () => {
  expect(matchesContentType({...cfg, header: false}, 'text/html')).toBe(true)
})

// ===========================================================================
// A verbatim transcription of the old detector — the oracle for the differential test
//
// The oldFindOrigin / oldDetect below are a **faithful transcription** of detect() in
// background/detect.js:81-106, and serve as the **oracle** for this file's differential test.
//
// Why transcribe the old implementation separately instead of building an "old semantics"
// helper out of the new implementation: such a helper would itself be the new implementation,
// i.e. marking its own homework — it could not catch a regression where matchOrigin and
// matchesContentType are changed together. The whole point of the task was to stay consistent
// with the old detector, and the one real defect found last round (header:false &&
// path:false being hit by mistake) can only be caught with the genuine old implementation as
// the reference.
//
// Maintenance rule: this transcription is a **copy** of background/detect.js. When the old
// file changes, change this in step and rerun this file's differential test; any difference
// between the two is either a bug or a hardening deliberately documented in a comment (see the
// "invalid regexp" case at the end of the file).
// ===========================================================================

/** The old content-type regexp (background/detect.js:100-101), transcribed verbatim */
const OLD_CONTENT_TYPE = /\btext\/(?:(?:(?:x-)?markdown)|plain)\b/i

/**
 * The old origin lookup chain (background/detect.js:84-97), transcribed verbatim.
 *
 * Order: exact origin -> protocol + host -> protocol + host with port -> protocol + wildcard
 * subdomain -> the `*://` variants -> `*://*`.
 */
function oldFindOrigin(
  origins: Record<string, OriginConfig>,
  url: string
): OriginConfig | undefined {
  const location = new URL(url)

  return (
    origins[location.origin] ||
    origins[location.protocol + '//' + location.hostname] ||
    origins[location.protocol + '//' + location.host] ||
    origins[location.protocol + '//*.' + location.hostname.replace(/^[^.]+\.(.*)/, '$1')] ||
    origins[location.protocol + '//*.' + location.host.replace(/^[^.]+\.(.*)/, '$1')] ||
    origins['*://' + location.hostname] ||
    origins['*://' + location.host] ||
    origins['*://*.' + location.hostname.replace(/^[^.]+\.(.*)/, '$1')] ||
    origins['*://*.' + location.host.replace(/^[^.]+\.(.*)/, '$1')] ||
    origins['*://*']
  )
}

/**
 * The old detect(content, url) (background/detect.js:99-105), transcribed verbatim.
 *
 * Three branches:
 *   1. header && path && match && content-type matches && the match regexp matches href
 *   2. header && !path && content-type matches
 *   3. path && match && !header && the match regexp matches href
 * Returns undefined when none of the three holds.
 */
function oldDetect(
  origins: Record<string, OriginConfig>,
  content: string,
  url: string
): OriginConfig | undefined {
  const location = new URL(url)
  const origin = oldFindOrigin(origins, url)

  return (
    (origin &&
      origin.header &&
      origin.path &&
      origin.match &&
      OLD_CONTENT_TYPE.test(content) &&
      new RegExp(origin.match).test(location.href)) ||
    (origin && origin.header && !origin.path && OLD_CONTENT_TYPE.test(content)) ||
    (origin && origin.path && origin.match && !origin.header && new RegExp(origin.match).test(location.href))
      ? origin
      : undefined
  )
}

/**
 * The old detect's three branches, reporting which one hit (1/2/3), 0 when none does.
 *
 * This is the same logic as oldDetect written a second way: oldDetect is the verbatim
 * transcription of background/detect.js, and this one only exists to check that the matrix
 * really exercises all three branches. The differential test cross-checks the two line by line
 * (hit or not, and whether it is the same config), so the two spellings cannot drift apart.
 */
function oldDetectBranch(
  origins: Record<string, OriginConfig>,
  content: string,
  url: string
): 0 | 1 | 2 | 3 {
  const location = new URL(url)
  const origin = oldFindOrigin(origins, url)

  if (
    origin &&
    origin.header &&
    origin.path &&
    origin.match &&
    OLD_CONTENT_TYPE.test(content) &&
    new RegExp(origin.match).test(location.href)
  ) {
    return 1
  }
  if (origin && origin.header && !origin.path && OLD_CONTENT_TYPE.test(content)) {
    return 2
  }
  if (
    origin &&
    origin.path &&
    origin.match &&
    !origin.header &&
    new RegExp(origin.match).test(location.href)
  ) {
    return 3
  }
  return 0
}

/**
 * The new implementation's end-to-end decision: the origin matches (matchOrigin) and the
 * content-type matches (matchesContentType). The "new" side of the differential test.
 */
function newDetect(
  origins: Record<string, OriginConfig>,
  contentType: string,
  url: string
): OriginConfig | undefined {
  const config = matchOrigin(origins, url)
  if (!config) {
    return undefined
  }
  return matchesContentType(config, contentType) ? config : undefined
}

test('header and path both off does not hit (in the old version that origin is disabled)', () => {
  const config: OriginConfig = {header: false, path: false, match: '/'}
  expect(matchOrigin({'https://example.com': config}, 'https://example.com/a.md')).toBeUndefined()
})

test('header and path both off: the old detect does not hit either', () => {
  const config: OriginConfig = {header: false, path: false, match: '/'}
  const origins = {'https://example.com': config}
  expect(oldDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBeUndefined()
  expect(newDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBeUndefined()
})

test('header and path both on hits', () => {
  const config: OriginConfig = {header: true, path: true, match: '\\.md$'}
  const origins = {'https://example.com': config}
  expect(oldDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBe(config)
  expect(newDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBe(config)
})

test('with only header on, the content-type decides', () => {
  const config: OriginConfig = {header: true, path: false, match: '\\.md$'}
  const origins = {'https://example.com': config}
  expect(oldDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBe(config)
  expect(oldDetect(origins, 'text/html', 'https://example.com/a.md')).toBeUndefined()
  expect(newDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBe(config)
  expect(newDetect(origins, 'text/html', 'https://example.com/a.md')).toBeUndefined()
})

test('with only path on, the content-type is ignored', () => {
  const config: OriginConfig = {header: false, path: true, match: '\\.md$'}
  const origins = {'https://example.com': config}
  expect(oldDetect(origins, 'text/html', 'https://example.com/a.md')).toBe(config)
  expect(newDetect(origins, 'text/html', 'https://example.com/a.md')).toBe(config)
})

// ===========================================================================
// The differential matrix: the old detect (oracle) vs the new implementation
// ===========================================================================

type MatrixRow = {
  label: string
  origins: Record<string, OriginConfig>
  url: string
  contentType: string
  header: boolean
  path: boolean
}

/** The keys registered in the origins table: covering the old lookup chain (exact / with port / protocol wildcard / subdomain wildcard / global / file://) */
const ORIGIN_KEYS = [
  {key: 'https://example.com', label: 'exact origin'},
  {key: 'https://example.com:8443', label: 'exact origin (with port)'},
  {key: '*://example.com', label: 'protocol wildcard'},
  {key: 'https://*.example.com', label: 'subdomain wildcard'},
  {key: '*://*', label: 'global wildcard'},
  {key: 'file://', label: 'file://'},
] as const

/** The URLs visited: with/without port, subdomain wildcard hit, path match/no match, file:// */
const URLS = [
  {url: 'https://example.com/a.md', label: 'https .md'},
  {url: 'https://example.com/a.txt', label: 'https not .md'},
  {url: 'https://example.com:8443/a.md', label: 'https with port .md'},
  {url: 'https://sub.example.com/a.md', label: 'subdomain .md'},
  {url: 'http://example.com/a.md', label: 'http .md'},
  {url: 'file:///C:/notes/a.md', label: 'file:// .md'},
] as const

/** The origin's match field: hits / does not hit / hits everything / empty (treated as unset by the old version) */
const MATCHES = [
  {match: '\\.md$', label: 'match hits .md'},
  {match: '\\.txt$', label: 'match does not hit .md'},
  {match: '/', label: 'match hits everything'},
  {match: '', label: 'match empty'},
] as const

/** content-type: markdown / x-markdown / plain / html / empty */
const CONTENT_TYPES = [
  {ct: 'text/markdown', label: 'markdown'},
  {ct: 'text/x-markdown', label: 'x-markdown'},
  {ct: 'text/plain', label: 'plain'},
  {ct: 'text/html', label: 'html'},
  {ct: '', label: 'empty content-type'},
] as const

/**
 * Matrix = origin key × header × path × match × content-type × url
 *        = 6 × 2 × 2 × 4 × 5 × 6 = 2880 rows.
 *
 * Each origins table registers exactly one entry, so "which one hit" is unambiguous and the
 * differential test can compare object identity directly.
 */
const MATRIX: MatrixRow[] = []
for (const originKey of ORIGIN_KEYS) {
  for (const header of [true, false]) {
    for (const path of [true, false]) {
      for (const m of MATCHES) {
        for (const ct of CONTENT_TYPES) {
          for (const u of URLS) {
            const origins: Record<string, OriginConfig> = {}
            origins[originKey.key] = {header, path, match: m.match}
            MATRIX.push({
              label: [
                originKey.label,
                `header=${header}`,
                `path=${path}`,
                m.label,
                ct.label,
                u.label,
              ].join(' | '),
              origins,
              url: u.url,
              contentType: ct.ct,
              header,
              path,
            })
          }
        }
      }
    }
  }
}

test('differential: the old detect and the new implementation agree row by row on the matrix', () => {
  const mismatches: string[] = []
  const oracleMismatches: string[] = []
  const perCombo = new Map<string, {hit: number, miss: number}>()
  const branchHits = {1: 0, 2: 0, 3: 0}

  for (const row of MATRIX) {
    const oldResult = oldDetect(row.origins, row.contentType, row.url)
    const newResult = newDetect(row.origins, row.contentType, row.url)
    const branch = oldDetectBranch(row.origins, row.contentType, row.url)

    // The oracle's two spellings must agree with each other: same hit/miss, same config
    const expected = branch === 0 ? undefined : oldFindOrigin(row.origins, row.url)
    if (oldResult !== expected) {
      oracleMismatches.push(
        `${row.label}\n    oldDetect: ${oldResult ? 'hit' : 'miss'}\n    oldDetectBranch: ${branch}`
      )
    }
    if (branch !== 0) {
      branchHits[branch]++
    }

    const combo = `header=${row.header} path=${row.path}`
    const stat = perCombo.get(combo) ?? {hit: 0, miss: 0}
    if (oldResult) {
      stat.hit++
    }
    else {
      stat.miss++
    }
    perCombo.set(combo, stat)

    // On a hit the same config object is compared; on a miss both sides are undefined
    if (oldResult !== newResult) {
      mismatches.push(
        `${row.label}\n    old: ${oldResult ? 'hit' : 'miss'}\n    new: ${newResult ? 'hit' : 'miss'}`
      )
    }
  }

  expect(mismatches).toEqual([])
  expect(oracleMismatches).toEqual([])

  // The matrix itself has to discriminate: it covers all four header/path combinations, with
  // both hits and misses
  expect(MATRIX.length).toBe(2880)
  expect([...perCombo.keys()].sort()).toEqual([
    'header=false path=false',
    'header=false path=true',
    'header=true path=false',
    'header=true path=true',
  ])
  for (const combo of ['header=true path=true', 'header=true path=false', 'header=false path=true']) {
    expect(perCombo.get(combo)!.hit).toBeGreaterThan(0)
    expect(perCombo.get(combo)!.miss).toBeGreaterThan(0)
  }
  // header and path both off = the origin is disabled: none of the old three branches applies,
  // so nothing hits. The real defect of the last round (the missing guard) landed exactly in
  // this cell.
  const disabled = perCombo.get('header=false path=false')!
  expect(disabled.hit).toBe(0)
  expect(disabled.miss).toBeGreaterThan(0)

  // Each of the old three branches hits at least once: the matrix skips none of them
  expect(branchHits[1]).toBeGreaterThan(0)
  expect(branchHits[2]).toBeGreaterThan(0)
  expect(branchHits[3]).toBeGreaterThan(0)
})

test('the differential matrix discriminates: a deliberately broken new implementation is caught by the oracle', () => {
  // Variant 1: missing the "header and path both off" guard — the real regression of the last
  // round
  const withoutDoubleOffGuard = (
    origins: Record<string, OriginConfig>,
    contentType: string,
    url: string
  ): OriginConfig | undefined => {
    const origin = oldFindOrigin(origins, url)
    if (!origin) {
      return undefined
    }
    if (origin.path && origin.match) {
      try {
        if (!new RegExp(origin.match).test(new URL(url).href)) {
          return undefined
        }
      }
      catch {
        return undefined
      }
    }
    return matchesContentType(origin, contentType) ? origin : undefined
  }

  // Variant 2: missing the path check (the match regexp no longer tests href)
  const withoutPathCheck = (
    origins: Record<string, OriginConfig>,
    contentType: string,
    url: string
  ): OriginConfig | undefined => {
    const origin = oldFindOrigin(origins, url)
    if (!origin) {
      return undefined
    }
    if (!origin.header && !origin.path) {
      return undefined
    }
    return matchesContentType(origin, contentType) ? origin : undefined
  }

  // Variant 3: missing the content-type check
  const withoutContentType = (
    origins: Record<string, OriginConfig>,
    contentType: string,
    url: string
  ): OriginConfig | undefined => {
    const origin = oldFindOrigin(origins, url)
    if (!origin) {
      return undefined
    }
    if (!origin.header && !origin.path) {
      return undefined
    }
    if (origin.path && origin.match) {
      try {
        if (!new RegExp(origin.match).test(new URL(url).href)) {
          return undefined
        }
      }
      catch {
        return undefined
      }
    }
    return origin
  }

  const diffCount = (
    mutant: (
      origins: Record<string, OriginConfig>,
      contentType: string,
      url: string
    ) => OriginConfig | undefined
  ) =>
    MATRIX.filter(
      (row) =>
        mutant(row.origins, row.contentType, row.url) !==
        oldDetect(row.origins, row.contentType, row.url)
    ).length

  // All three variants are caught by the oracle — proving the matrix really checks row by row
  // rather than "happening to agree everywhere"
  expect(diffCount(withoutDoubleOffGuard)).toBeGreaterThan(0)
  expect(diffCount(withoutPathCheck)).toBeGreaterThan(0)
  expect(diffCount(withoutContentType)).toBeGreaterThan(0)
})

test('invalid regexp: the old version throws, the new one treats it as no match (deliberate hardening, not part of the matrix)', () => {
  const origins = {'https://example.com': {header: false, path: true, match: '['}}

  expect(() => oldDetect(origins, 'text/markdown', 'https://example.com/a.md')).toThrow()
  expect(newDetect(origins, 'text/markdown', 'https://example.com/a.md')).toBeUndefined()
})

test('the default match carries a (?i) prefix — JS has no inline flags, so compileMatch strips it into the i flag', () => {
  // (?i) is a **syntax error** in JavaScript. This used to be a direct
  // `new RegExp(config.match)`, so the catch silently treated it as "no match" — and **not a
  // single page could be rendered by the extension**.
  const withFlag = '(?i)\.(?:md|markdown)$'
  expect(() => new RegExp(withFlag)).toThrow()

  const compiled = compileMatch(withFlag)
  expect(compiled.source).toBe('\.(?:md|markdown)$')
  expect(compiled.flags).toBe('i')
  expect(new RegExp(compiled.source, compiled.flags).test('a.MD')).toBe(true)
})

test('a regexp the user wrote stays case sensitive without (?i)', () => {
  const compiled = compileMatch('\.(?:md)$')
  expect(compiled.flags).toBe('')
  expect(new RegExp(compiled.source, compiled.flags).test('a.MD')).toBe(false)
  expect(new RegExp(compiled.source, compiled.flags).test('a.md')).toBe(true)
})

test('the default match matches a real local .md path', () => {
  const origins = {'file://': {header: true, path: true, match: NEW_DEFAULT_MATCH}}
  const url = 'file:///C:/Users/13810/src/markdown-viewer/.superpowers/sdd/task-9-brief.md'
  expect(matchOrigin(origins, url)).toBeDefined()
})
