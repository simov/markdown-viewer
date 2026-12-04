/**
 * Origin matching: find the entry of the storage `origins` table that matches a URL.
 *
 * Pure functions — no `chrome.*` API and no module-level mutable state.
 */

export type OriginConfig = {
  header: boolean
  path: boolean
  match: string
}

/** The content-type test: markdown / x-markdown / plain. */
const CONTENT_TYPE = /\btext\/(?:(?:(?:x-)?markdown)|plain)\b/i

/**
 * Find the origin configuration that matches `url`.
 *
 * The order is the same as the old `background/detect.js`:
 * exact origin → protocol + host → protocol + host with port → protocol + wildcard
 * subdomain → the `*://` variants → `*://*`.
 *
 * A matching origin still has to pass the path test: when `config.path` is true,
 * `config.match` is tested against the full URL. A user-written match gets **no** `i` flag
 * (it stays case sensitive) — only the default match swapped in by the migration carries
 * its own `(?i)`.
 *
 * When header and path are **both** off, nothing matches: the old `background/detect.js`
 * had three branches and every one of them required header or path to be true, so an
 * origin with both switches off is effectively disabled. The guard has to live here —
 * `matchesContentType` cannot express "both off" on its own (it is always true when
 * `header` is false).
 *
 * The content-type decision is **not** made here; `matchesContentType` owns it.
 */
export function matchOrigin(
  origins: Record<string, OriginConfig>,
  url: string
): OriginConfig | undefined {
  const location = new URL(url)

  const config =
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

  if (!config) {
    return undefined
  }

  // header and path both off = this origin is disabled (none of the old detect branches
  // would have applied).
  if (!config.header && !config.path) {
    return undefined
  }

  if (config.path) {
    if (!config.match) {
      return undefined
    }
    try {
      const compiled = compileMatch(config.match)
      if (!new RegExp(compiled.source, compiled.flags).test(location.href)) {
        return undefined
      }
    } catch (err) {
      // An invalid regexp counts as "no match" so the detection chain does not die —
      // but it **has to say so**: silently returning undefined turns "the regexp is
      // wrong" into "the extension does nothing at all", which is the hardest kind of
      // breakage to diagnose.
      console.warn(
        '[markdown-viewer] the origin match regexp does not compile, skipping that origin: ' + config.match,
        err
      )
      return undefined
    }
  }

  return config
}

/**
 * Compile a stored match regexp into a JS regexp.
 *
 * ## Why the `(?i)` layer exists
 *
 * **JS regexps have no inline flags** — `(?i)` is a **syntax error** in JavaScript (that
 * is PCRE / Python syntax). But the default match has to be case insensitive (`.MD` must
 * work too, spec §A1 / upstream #245), while **a regexp the user wrote has to stay case
 * sensitive** (an existing match must not change meaning).
 *
 * So the convention is: **the stored value may carry a single `(?i)` prefix** (which is
 * how the migration swaps the old default by byte comparison), and compiling **strips
 * it** and turns it into the JS `i` flag. Everything after the prefix is compiled
 * **verbatim** — what the user wrote is what runs.
 */
export function compileMatch(match: string): {source: string; flags: string} {
  if (match.startsWith('(?i)')) {
    return {source: match.slice('(?i)'.length), flags: 'i'}
  }
  return {source: match, flags: ''}
}

/**
 * Whether the content-type is acceptable. `config.header === false` means "do not look at
 * the content-type", which is always true.
 */
export function matchesContentType(config: OriginConfig, contentType: string): boolean {
  if (!config.header) {
    return true
  }
  return CONTENT_TYPE.test(contentType ?? '')
}
