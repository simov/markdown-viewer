/**
 * The manifest step: validate `manifest.<browser>.json`, then copy it to
 * `dist/<browser>/manifest.json`.
 *
 * ## Why validate
 *
 * A broken manifest makes the browser **refuse to load the extension at all** — and the
 * browser's own message is usually a vague "manifest is invalid", which is painful to
 * trace. The assertions run during the build instead, and a failure **fails the build**; a
 * bad manifest never ends up in a package.
 *
 * ## Why the two manifests differ
 *
 * MDN browser-compat-data (`webextensions/manifest/background.json`), measured:
 *
 * | Key | Chrome | Firefox |
 * |---|---|---|
 * | `background.service_worker` | 88 | **not supported** |
 * | `background.scripts` | **MV2 only** | 48 |
 * | `background.type` | 92 | 112 |
 *
 * So Chrome must use `service_worker` and Firefox must use `scripts`. The long list in the
 * old Firefox manifest (`/vendor/markdown-it.min.js`, `/background/storage.js`, …) is gone:
 * the background is now **one** source producing **one** `background/index.js`, with the
 * other modules pulled in through ESM imports.
 */
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {assertExists} from '../lib/assert'
import {paths} from '../lib/paths'

type Browser = 'chrome' | 'firefox'

/** The extension version. Chrome and Firefox must agree. */
const EXPECTED_VERSION = '6.0'
/** Firefox's add-on id. */
const EXPECTED_GECKO_ID = 'markdown-viewer@outofindex.com'
/**
 * The Firefox floor.
 *
 * 121 is not arbitrary: **before Firefox 121 an MV3 background page never started at all**
 * (MDN: "Before Firefox 121, Firefox did not start the background page if `service_worker`
 * is not specified"). 110 leaves the extension silently half-dead on Firefox.
 */
const EXPECTED_STRICT_MIN_VERSION = '121.0'
/**
 * The Chrome floor.
 *
 * 120 is not arbitrary: `optional_host_permissions` in the manifest is a **Chrome 120** key
 * — without it the "grant on demand" path for origins does not work on older Chrome. The
 * CHANGELOG says "Chrome 120 or newer", so **declare** it instead of leaving it a wish.
 */
const EXPECTED_MINIMUM_CHROME_VERSION = '120'
/** The background entry. Chrome's service_worker and Firefox's scripts both point at it. */
const BACKGROUND_ENTRY = '/background/index.js'

/** The manifest keys this step cares about. Anything else is ignored. */
type Manifest = {
  manifest_version?: unknown
  version?: unknown
  minimum_chrome_version?: unknown
  background?: {
    service_worker?: unknown
    scripts?: unknown
    type?: unknown
  }
  permissions?: unknown
  optional_permissions?: unknown
  web_accessible_resources?: unknown
  browser_specific_settings?: {
    gecko?: {
      id?: unknown
      strict_min_version?: unknown
    }
  }
}

/** Throw when the condition does not hold. The message must name the browser and the key. */
function check(condition: boolean, browser: Browser, what: string, detail: string): void {
  if (!condition) {
    throw new Error(`manifest (${browser}): ${what} — ${detail}`)
  }
}

/**
 * Read a string array.
 *
 * **Absent** means an empty array (that is legitimate — no permissions is no permissions);
 * **present but not an array of strings** is a **structural error** in the manifest and must
 * fail loudly: treating it as an empty array would turn "permissions was written as a
 * string" into "no permissions", and a structurally broken manifest must not pass
 * validation quietly.
 */
function stringArray(value: unknown, what: string, browser: Browser): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new Error(
      `manifest (${browser}): ${what} — must be an array of strings, got ${JSON.stringify(value)}`,
    )
  }
  const notStrings = value.filter(item => typeof item !== 'string')
  if (notStrings.length > 0) {
    throw new Error(
      `manifest (${browser}): ${what} — must contain only strings, got ${JSON.stringify(notStrings)}`,
    )
  }
  return value as string[]
}

/**
 * Validate one manifest. **Any failing assertion throws** — the build fails.
 *
 * The assertions fall into four groups:
 *
 * 1. **the seven shared / browser-specific assertions**;
 * 2. **least privilege** — `webRequest` has no purpose any more (spec §6.9 removed the old
 *    one-shot wakeup reload), and keeping it asks the user for a permission nothing uses;
 * 3. **versions** — `manifest_version` must be 3, and both manifests must carry the same
 *    `version`;
 * 4. **structure** — a `permissions` / `optional_permissions` that is not an array is a
 *    structural error and must fail loudly rather than count as "no permissions".
 *
 * The manifest is a parameter so a test can prove the assertions **really do fail**: a
 * validation that passes silently is no validation.
 */
export function assertManifest(manifest: unknown, browser: Browser): void {
  const m = (manifest ?? {}) as Manifest
  const background = m.background ?? {}
  const permissions = stringArray(m.permissions, 'permissions', browser)
  const optional = stringArray(m.optional_permissions, 'optional_permissions', browser)

  // ---- true for both manifests ---------------------------------------
  // Manifest V3 only — MV2 keys (background.page / browser_action, …) are rejected outright
  // by the browser under MV3, so a mistake has to fail loudly here.
  check(
    m.manifest_version === 3,
    browser,
    'manifest_version',
    `expected 3, got ${JSON.stringify(m.manifest_version)}`,
  )
  check(
    m.version === EXPECTED_VERSION,
    browser,
    'version',
    `expected ${JSON.stringify(EXPECTED_VERSION)}, got ${JSON.stringify(m.version)}`,
  )
  check(
    Array.isArray(m.web_accessible_resources) && m.web_accessible_resources.length > 0,
    browser,
    'web_accessible_resources',
    'must be a non-empty array',
  )

  // ---- least privilege -----------------------------------------------
  check(
    !permissions.includes('webRequest'),
    browser,
    'permissions',
    'must not contain "webRequest"',
  )
  check(
    !optional.includes('webRequest'),
    browser,
    'optional_permissions',
    'must not contain "webRequest"',
  )

  // ---- background ----------------------------------------------------
  if (browser === 'chrome') {
    // Chrome MV3: only service_worker. Before Chrome 121, the presence of
    // `background.scripts` makes the browser **refuse to load the whole extension** — and
    // the floor here is Chrome 120.
    check(
      background.service_worker === BACKGROUND_ENTRY,
      browser,
      'background.service_worker',
      `expected ${JSON.stringify(BACKGROUND_ENTRY)}, got ${JSON.stringify(background.service_worker)}`,
    )
    check(
      background.scripts === undefined,
      browser,
      'background.scripts',
      'must not be present in a Manifest V3 extension for Chrome',
    )
    // The floor has to be **declared** — the CHANGELOG says "Chrome 120 or newer", so the
    // manifest has to say so too (`optional_host_permissions` is itself a Chrome 120 key,
    // which makes 120 the real floor).
    check(
      m.minimum_chrome_version === EXPECTED_MINIMUM_CHROME_VERSION,
      browser,
      'minimum_chrome_version',
      `expected ${JSON.stringify(EXPECTED_MINIMUM_CHROME_VERSION)}, got ${JSON.stringify(m.minimum_chrome_version)}`,
    )
  } else {
    // Firefox MV3: no service_worker, only scripts.
    const scripts = background.scripts
    check(
      Array.isArray(scripts) && scripts.length === 1 && scripts[0] === BACKGROUND_ENTRY,
      browser,
      'background.scripts',
      `expected exactly [${JSON.stringify(BACKGROUND_ENTRY)}], got ${JSON.stringify(scripts)}`,
    )
    check(
      background.service_worker === undefined,
      browser,
      'background.service_worker',
      'must not be present — Firefox MV3 does not support service workers',
    )
  }
  // Both support `type: "module"` (Chrome 92+ / Firefox 112+).
  check(
    background.type === 'module',
    browser,
    'background.type',
    `expected "module", got ${JSON.stringify(background.type)}`,
  )

  // ---- Firefox only --------------------------------------------------
  if (browser === 'firefox') {
    const gecko = m.browser_specific_settings?.gecko ?? {}
    check(
      gecko.id === EXPECTED_GECKO_ID,
      browser,
      'browser_specific_settings.gecko.id',
      `expected ${JSON.stringify(EXPECTED_GECKO_ID)}, got ${JSON.stringify(gecko.id)}`,
    )
    check(
      gecko.strict_min_version === EXPECTED_STRICT_MIN_VERSION,
      browser,
      'browser_specific_settings.gecko.strict_min_version',
      `expected ${JSON.stringify(EXPECTED_STRICT_MIN_VERSION)}, got ${JSON.stringify(gecko.strict_min_version)}`,
    )
    // Firefox does not understand `minimum_chrome_version` — it is simply ignored. Keeping
    // it only makes people believe the Firefox floor is that version (it is 121.0).
    check(
      m.minimum_chrome_version === undefined,
      browser,
      'minimum_chrome_version',
      'must not be present — Firefox uses browser_specific_settings.gecko.strict_min_version',
    )
  }
}

/**
 * The manifest step: read `manifest.<browser>.json`, validate it, copy it to
 * `dist/<browser>/manifest.json`. A missing source, invalid JSON or a failing assertion all
 * fail the build.
 *
 * `source` / `targetDir` are optional — by default the source at the repository root and
 * `dist/<browser>/`. They exist so a test can **prove the validation is really wired into
 * the build step**: point it at a deliberately broken manifest and assert this step throws
 * and writes **no** output.
 */
export async function buildManifest(
  browser: Browser,
  source: string = resolve(paths.root, `manifest.${browser}.json`),
  targetDir: string = resolve(paths.dist, browser),
): Promise<void> {
  assertExists(source, `manifest source (${browser})`)

  const raw = await readFile(source, 'utf8')
  let manifest: unknown
  try {
    manifest = JSON.parse(raw)
  } catch (err) {
    throw new Error(`manifest.${browser}.json: invalid JSON — ${(err as Error).message}`)
  }

  assertManifest(manifest, browser)

  // The manifest version has to match package.json's — two places carrying a version number
  // will drift eventually. When they do, fail loudly instead of shipping two packages with
  // different versions.
  const pkgVersion = await packageVersion()
  check(
    pkgVersion === EXPECTED_VERSION,
    browser,
    'package.json version',
    `expected ${EXPECTED_VERSION}, got ${pkgVersion}`,
  )

  await mkdir(targetDir, {recursive: true})
  await writeFile(resolve(targetDir, 'manifest.json'), raw)
  console.log(`[manifest] ${browser}: wrote ${resolve(targetDir, 'manifest.json')}`)
}

/**
 * The version from package.json, as major.minor — the manifest uses the two-part form
 * ("6.0").
 */
async function packageVersion(): Promise<string> {
  const file = resolve(paths.root, 'package.json')
  assertExists(file, 'package.json')
  const raw = JSON.parse(await readFile(file, 'utf8')) as {version?: string}
  return String(raw.version ?? '').split('.').slice(0, 2).join('.')
}
