import {mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {unzipSync, zip as fflateZip} from 'fflate'
import {assertExists} from './assert'

/**
 * Zip a directory. `7za` is preferred (installed on this machine); when it is not on PATH
 * the fallback is fflate. The fallback **always** logs — no silent degradation.
 */

export async function zipDir(srcDir: string, outFile: string): Promise<void> {
  const source = resolve(srcDir)
  const target = resolve(outFile)
  assertExists(source, 'zip source directory')

  const names = await listFiles(source, source, target)
  if (names.length === 0) {
    throw new Error(`zip source directory is empty: ${source}`)
  }

  const sevenZip = Bun.which('7za')
  if (sevenZip) {
    await zipWith7za(source, target, sevenZip)
  } else {
    console.warn('[zip] 7za not found on PATH, falling back to fflate')
    await zipWithFflate(source, target)
  }

  await verifyArchive(target, names)
}

/** Pack with `7za`: paths inside the archive are relative to `srcDir`. */
export async function zipWith7za(srcDir: string, outFile: string, sevenZip = Bun.which('7za')): Promise<void> {
  if (!sevenZip) {
    throw new Error('7za not found on PATH')
  }
  const source = resolve(srcDir)
  const target = resolve(outFile)
  // Delete the old archive first: `7za a` appends, so leftover entries would end up in the
  // new package.
  await rm(target, {force: true})

  const proc = Bun.spawn([sevenZip, 'a', '-tzip', target, '.'], {
    cwd: source,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (code !== 0) {
    throw new Error(`7za failed with exit code ${code}: ${stderr.trim() || stdout.trim()}`)
  }
}

/** Pack with fflate: pure JS, used when `7za` is unavailable. */
export async function zipWithFflate(srcDir: string, outFile: string): Promise<void> {
  const source = resolve(srcDir)
  const target = resolve(outFile)
  const names = await listFiles(source, source, target)

  const files: Record<string, Uint8Array> = {}
  for (const name of names) {
    files[name] = new Uint8Array(await readFile(join(source, ...name.split('/'))))
  }

  const zipped = await new Promise<Uint8Array>((done, fail) => {
    fflateZip(files, {level: 6}, (err, data) => (err ? fail(err) : done(data)))
  })
  await mkdir(dirname(target), {recursive: true})
  await writeFile(target, zipped)
}

/** List the files under a directory recursively; keys are relative paths (forward slashes). */
async function listFiles(dir: string, base: string, exclude: string): Promise<string[]> {
  const names: string[] = []
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name)
    if (resolve(full) === exclude) {
      continue
    }
    if (entry.isDirectory()) {
      names.push(...(await listFiles(full, base, exclude)))
    } else if (entry.isFile()) {
      names.push(relative(base, full).split(sep).join('/'))
    }
  }
  return names
}

/** Read the archive back and confirm every source file is in it — an empty or malformed package fails the build. */
async function verifyArchive(target: string, names: string[]): Promise<void> {
  const entries = unzipSync(new Uint8Array(await readFile(target)))
  const archived = Object.keys(entries).filter(name => !name.endsWith('/'))
  const missing = names.filter(name => !archived.includes(name))
  if (missing.length > 0) {
    throw new Error(`zip archive ${target} is missing ${missing.length} file(s): ${missing.join(', ')}`)
  }
}
