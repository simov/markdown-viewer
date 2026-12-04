import {afterAll, expect, test} from 'bun:test'
import {MAX_SOURCE_BYTES, fetchSource} from '../../src/background/source'

/**
 * Start a local server and run the whole chain through a real fetch.
 *
 * fetch is not mocked: decoding, BOM handling and content-length all have to go through real
 * Response objects, and a mocked response would bypass half the logic.
 */

const servers: {stop: () => void}[] = []

afterAll(() => {
  for (const server of servers) server.stop()
})

/** Start a local server and return its root URL. */
function serve(handler: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({port: 0, fetch: handler})
  servers.push(server)
  return `http://127.0.0.1:${server.port}/`
}

test('a normal fetch returns the decoded body', async () => {
  const url = serve(() => new Response('# Title\n\nbody em-dash — end', {
    headers: {'content-type': 'text/markdown; charset=utf-8'},
  }))

  const result = await fetchSource(url)

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.markdown).toBe('# Title\n\nbody em-dash — end')
})

test('returns the content-type of the response', async () => {
  const url = serve(() => new Response('# hi', {
    headers: {'content-type': 'text/markdown; charset=utf-8'},
  }))

  const result = await fetchSource(url)

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.contentType).toContain('text/markdown')
})

test('decodes according to the charset declared in the response headers', async () => {
  // 0x97 is an em-dash in windows-1252. Decoded as UTF-8 it becomes U+FFFD.
  const bytes = new Uint8Array([0x3c, 0x70, 0x3e, 0x97, 0x3c, 0x2f, 0x70, 0x3e])
  const url = serve(() => new Response(bytes, {
    headers: {'content-type': 'text/plain; charset=windows-1252'},
  }))

  const result = await fetchSource(url)

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.markdown).toBe('<p>—</p>')
})

test('a failed fetch returns an error instead of throwing', async () => {
  const result = await fetchSource('http://127.0.0.1:1/x')

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(typeof result.error).toBe('string')
  expect(result.error.length).toBeGreaterThan(0)
})

test('gives up when the source exceeds 10MB', async () => {
  const url = serve(() => new Response('x'.repeat(11 * 1024 * 1024)))

  const result = await fetchSource(url)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error).toContain('too large')
})

test('without a content-length header, the actual byte count stops it', async () => {
  // A streaming response has no content-length — only the actual byte count can catch it.
  const url = serve(() => new Response(
    new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024).fill(0x61)
        for (let i = 0; i < 11; i++) controller.enqueue(chunk)
        controller.close()
      },
    }),
    {headers: {'content-type': 'text/markdown'}},
  ))

  const result = await fetchSource(url)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error).toContain('too large')
})

test('the limit is exactly 10MB', () => {
  expect(MAX_SOURCE_BYTES).toBe(10 * 1024 * 1024)
})
