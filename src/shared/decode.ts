/**
 * Charset-aware byte decoding. Pure functions — no `chrome.*` API.
 *
 * Order: the BOM wins (a BOM is more trustworthy than the charset declared in the
 * headers), then the `charset` parameter of the content-type, then utf-8.
 */

const CHARSET = /charset\s*=\s*"?([^";,\s]+)"?/i

/**
 * Decode a byte stream.
 *
 * - BOM: EF BB BF → utf-8, FF FE → utf-16le, FE FF → utf-16be (the BOM itself is stripped)
 * - otherwise the encoding name comes from the `charset=` parameter of the content-type
 * - an invalid / unknown encoding name falls back to utf-8 instead of throwing
 */
export function decodeBuffer(buffer: ArrayBuffer, contentType: string | null): string {
  const bytes = new Uint8Array(buffer)

  let encoding = 'utf-8'
  let start = 0

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8'
    start = 3
  }
  else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le'
    start = 2
  }
  else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be'
    start = 2
  }
  else {
    const found = contentType ? CHARSET.exec(contentType) : null
    encoding = found ? found[1] : 'utf-8'
  }

  const body = bytes.subarray(start)

  try {
    return new TextDecoder(encoding, {fatal: false}).decode(body)
  }
  catch {
    // Unknown encoding name: fall back to utf-8 rather than pushing the error at the
    // caller.
    return new TextDecoder('utf-8', {fatal: false}).decode(body)
  }
}
