import {describe, expect, test} from 'bun:test'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assertExists, assertContains, assertNotContains, assertNotEmpty} from '../../build/lib/assert'

test('assertExists throws an error containing the label', () => {
  expect(() => assertExists('/definitely/not/here.css', 'theme file')).toThrow(/theme file/)
})

test('assertExists does not throw when the path exists', () => {
  expect(() => assertExists(import.meta.dir, 'a dir')).not.toThrow()
})

test('assertNotEmpty rejects a zero-byte file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mdv-assert-'))
  try {
    const empty = join(dir, 'empty.css')
    const filled = join(dir, 'filled.css')
    await writeFile(empty, '')
    await writeFile(filled, 'body{color:red}')

    expect(() => assertNotEmpty(empty, 'theme output')).toThrow(/theme output/)
    expect(() => assertNotEmpty(empty, 'theme output')).toThrow(/empty/)
    expect(() => assertNotEmpty(filled, 'theme output')).not.toThrow()
    // A missing file counts as a failure too.
    expect(() => assertNotEmpty(join(dir, 'nope.css'), 'theme output')).toThrow(/theme output/)
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})

test('assertContains throws an error containing the needle', () => {
  expect(() => assertContains('abc', 'xyz', 'anchor rule')).toThrow(/anchor rule/)
})

test('assertContains does not throw when the needle is present', () => {
  expect(() => assertContains('abc', 'b', 'anchor rule')).not.toThrow()
})

test('assertNotContains throws an error containing the label when the needle is present', () => {
  expect(() => assertNotContains('abc', 'b', 'anchor rule')).toThrow(/anchor rule/)
  expect(() => assertNotContains('abc', 'b', 'anchor rule')).toThrow(/NOT to contain/)
})

test('assertNotContains does not throw when the needle is absent', () => {
  expect(() => assertNotContains('abc', 'xyz', 'anchor rule')).not.toThrow()
})
