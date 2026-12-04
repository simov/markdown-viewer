/**
 * Fetching and decoding the source.
 *
 * The content script no longer reads the source out of the DOM with
 * `$('pre').innerText` (that leaves the character set to the browser's guess and
 * turns em dashes into mojibake — upstream #293 / #275). The background fetches the
 * bytes once, decodes them according to the `charset` in the response headers, and
 * hands the text to the content script through the boot message.
 *
 * ## Limit
 *
 * 10 MB, checked twice:
 * 1. the `content-length` response header — if it is too large, give up **without**
 *    reading the body into memory;
 * 2. the number of bytes actually read — for when the header lies (or is missing).
 *
 * A failed fetch does **not** throw, it returns `{ok: false, error}`; the caller
 * decides what to do (the boot message falls back to the page text, autoreload just
 * skips this round).
 */
import {decodeBuffer} from '../shared/decode'

/** Maximum source size (bytes). */
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024

export type FetchResult =
  | {ok: true, markdown: string, contentType: string | null}
  | {ok: false, error: string}

/**
 * Fetch the body of a URL.
 *
 * `file://` is covered by the extension's `file:///*` permission; remote origins by
 * the host permission the user granted — a background fetch is not subject to CORS.
 */
export async function fetchSource(url: string): Promise<FetchResult> {
  let response: Response
  try {
    response = await fetch(url, {cache: 'no-store'})
  } catch (err) {
    return {ok: false, error: errorMessage(err)}
  }

  if (!response.ok) {
    return {ok: false, error: 'HTTP ' + response.status}
  }

  const contentType = response.headers.get('content-type')

  // First check: the size declared by the headers. Too large → do not even read it.
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) {
    return {ok: false, error: 'source too large (' + declared + ' bytes)'}
  }

  let buffer: ArrayBuffer
  try {
    buffer = await response.arrayBuffer()
  } catch (err) {
    return {ok: false, error: errorMessage(err)}
  }

  // Second check: the actual byte count. The header may lie, or be missing.
  if (buffer.byteLength > MAX_SOURCE_BYTES) {
    return {ok: false, error: 'source too large (' + buffer.byteLength + ' bytes)'}
  }

  return {ok: true, markdown: decodeBuffer(buffer, contentType), contentType}
}

/** Error message: prefer `error.message`, fall back to the string itself. */
function errorMessage(err: unknown): string {
  const message = (err as {message?: unknown})?.message
  return typeof message === 'string' && message ? message : String(err)
}
