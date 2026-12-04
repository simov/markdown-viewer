import {describe, expect, test} from 'bun:test'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {unzipSync} from 'fflate'
import {zipDir, zipWith7za, zipWithFflate} from '../../build/lib/zip'

/** Build a temporary tree: src/manifest.json and src/sub/index.js. */
async function fixture(): Promise<{base: string; src: string; out: string}> {
  const base = await mkdtemp(join(tmpdir(), 'mdv-zip-'))
  const src = join(base, 'src')
  await mkdir(join(src, 'sub'), {recursive: true})
  await writeFile(join(src, 'manifest.json'), '{"name":"markdown-viewer"}')
  await writeFile(join(src, 'sub', 'index.js'), 'console.log(1)')
  return {base, src, out: join(base, 'out.zip')}
}

/** Read the file entries back out of the zip (directory entries end in `/` and are skipped). */
async function readEntries(out: string): Promise<Record<string, string>> {
  const files = unzipSync(new Uint8Array(await readFile(out)))
  const entries: Record<string, string> = {}
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) {
      continue
    }
    entries[name] = new TextDecoder().decode(data)
  }
  return entries
}

const expected = {
  'manifest.json': '{"name":"markdown-viewer"}',
  'sub/index.js': 'console.log(1)',
}

test('zipWithFflate produces a structurally correct zip', async () => {
  const {base, src, out} = await fixture()
  try {
    await zipWithFflate(src, out)
    expect(await readEntries(out)).toEqual(expected)
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})

test.skipIf(!Bun.which('7za'))('zipWith7za produces a structurally correct zip', async () => {
  const {base, src, out} = await fixture()
  try {
    await zipWith7za(src, out)
    expect(await readEntries(out)).toEqual(expected)
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})

test('zipDir produces a structurally correct zip', async () => {
  const {base, src, out} = await fixture()
  try {
    await zipDir(src, out)
    expect(await readEntries(out)).toEqual(expected)
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})

test('zipDir fails outright on an empty directory', async () => {
  const base = await mkdtemp(join(tmpdir(), 'mdv-zip-'))
  const src = join(base, 'empty')
  await mkdir(src)
  try {
    await expect(zipDir(src, join(base, 'out.zip'))).rejects.toThrow(/empty/)
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})
