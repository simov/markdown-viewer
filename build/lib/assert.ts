import {existsSync, statSync} from 'node:fs'

/**
 * Build-time assertions. A failure has to be loud — every message starts with `label` so
 * the build log tells you which artifact is at fault.
 */

export function assertExists(path: string, label: string): void {
  if (!existsSync(path)) {
    throw new Error(`${label}: path does not exist: ${path}`)
  }
}

/**
 * The file must exist **and be non-empty**.
 *
 * Asserting existence alone is not enough: a zero-byte source (or one whose content was
 * dropped entirely) produces a zero-byte artifact, and the build still passes and the
 * artifact still ships. The spec is explicit about "never produce an empty file".
 */
export function assertNotEmpty(path: string, label: string): void {
  assertExists(path, label)
  if (statSync(path).size === 0) {
    throw new Error(`${label}: file is empty: ${path}`)
  }
}

export function assertContains(haystack: string, needle: string, label: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(`${label}: expected to contain ${JSON.stringify(needle)}`)
  }
}

/**
 * The file must **not** contain a piece of content. Throws when it does.
 *
 * The inverse of `assertContains`, used to assert "the artifact does not contain an API it
 * must not use" — for example `importScripts(` in the background artifact (that API does
 * not exist in a Firefox background page at all).
 */
export function assertNotContains(haystack: string, needle: string, label: string): void {
  if (haystack.includes(needle)) {
    throw new Error(`${label}: expected NOT to contain ${JSON.stringify(needle)}`)
  }
}
