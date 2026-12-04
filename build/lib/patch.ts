/**
 * Build-time patch helpers. Every rewrite of a third-party artifact (prism / mermaid /
 * theme CSS, …) goes through these — a pattern that does not match fails the build, it is
 * never skipped silently.
 */

/** Truncate a long pattern so the build log shows which fragment did not match. */
function snippet(from: string): string {
  const flat = from.replace(/\s+/g, ' ')
  return flat.length > 80 ? flat.slice(0, 80) + '...' : flat
}

/** Count the non-overlapping occurrences of `needle` in `source` (same semantics as `replaceAll`). */
function countOccurrences(source: string, needle: string): number {
  let count = 0
  let index = source.indexOf(needle)
  while (index !== -1) {
    count++
    index = source.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * Can `pattern` match the empty string?
 *
 * A regexp that can match the empty string replaces nothing but zero-length matches — the
 * replacement semantics are not what the caller wants at all. On top of that
 * `countOccurrences` loops forever on an empty needle (`indexOf('')` always returns 0),
 * and hanging is worse than throwing, so empty patterns are rejected here.
 */
function matchesEmpty(pattern: RegExp): boolean {
  // Retry without g / y: those flags make test() carry lastIndex state.
  const probe = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
  return probe.test('')
}

/**
 * Replace `from` with `to`, exactly once.
 *
 * Throws when `from` is not found, and also when it is found more than once — replacing
 * only the first occurrence leaves a half-patched artifact, and the build has to fail
 * loudly. Use `applyPatchAll` for patterns that legitimately match several times.
 */
export function applyPatch(source: string, from: string, to: string, label: string): string {
  if (from === '') {
    throw new Error(`${label}: pattern must not be empty`)
  }
  const first = source.indexOf(from)
  if (first === -1) {
    throw new Error(`${label}: pattern not found: ${JSON.stringify(snippet(from))}`)
  }
  const occurrences = countOccurrences(source, from)
  if (occurrences > 1) {
    throw new Error(
      `${label}: pattern occurs ${occurrences} times, expected exactly one: ` +
        `${JSON.stringify(snippet(from))} — use applyPatchAll for patterns that match multiple times`,
    )
  }
  // Replace with a function so a `$` in `to` is not treated as a replacement pattern.
  return source.replace(from, () => to)
}

/** Replace every match of the global regexp with `to`; throws when nothing matches. */
export function applyPatchAll(source: string, pattern: RegExp, to: string, label: string): string {
  if (matchesEmpty(pattern)) {
    throw new Error(`${label}: pattern must not match the empty string: ${pattern}`)
  }
  const global = pattern.flags.includes('g') ? pattern : new RegExp(pattern.source, pattern.flags + 'g')
  const matches = source.match(global)
  if (!matches || matches.length === 0) {
    throw new Error(`${label}: pattern not found: ${pattern}`)
  }
  return source.replace(global, () => to)
}
