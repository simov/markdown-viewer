import {expect, test} from 'bun:test'
import {existsSync} from 'node:fs'
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {cleanArtifacts} from '../../build/build'
import {paths} from '../../build/lib/paths'

test('cleanArtifacts removes the dist directory and the root zip', async () => {
  const base = await mkdtemp(join(tmpdir(), 'mdv-clean-'))
  try {
    await mkdir(join(base, 'dist', 'chrome'), {recursive: true})
    await writeFile(join(base, 'dist', 'chrome', 'manifest.json'), '{}')
    await writeFile(join(base, 'markdown-viewer-chrome.zip'), 'stale archive')
    await writeFile(join(base, 'markdown-viewer-firefox.zip'), 'other browser archive')

    await cleanArtifacts('chrome', base, join(base, 'dist'))

    expect(existsSync(join(base, 'dist', 'chrome'))).toBe(false)
    expect(existsSync(join(base, 'markdown-viewer-chrome.zip'))).toBe(false)
    // The other browser's archive must not be dragged into it.
    expect(existsSync(join(base, 'markdown-viewer-firefox.zip'))).toBe(true)
  } finally {
    await rm(base, {recursive: true, force: true})
  }
})

test('a build that fails halfway leaves no zip from the previous round at the root', async () => {
  // Copy the build script into a sandbox and run it there: every path is derived from
  // import.meta.dir, so the sandbox root is the sandbox itself and the repository's real
  // artifacts are untouched.
  const sandbox = resolve(paths.dist, '__cleanup-test__')
  await rm(sandbox, {recursive: true, force: true})
  await mkdir(sandbox, {recursive: true})
  try {
    await cp(resolve(paths.root, 'build'), resolve(sandbox, 'build'), {recursive: true})
    await cp(resolve(paths.root, 'package.json'), resolve(sandbox, 'package.json'))
    // src/ is copied too: the vendor step bundles the three content-script compilers.
    await cp(resolve(paths.root, 'src'), resolve(sandbox, 'src'), {recursive: true})
    // manifest.chrome.json is deliberately not copied — the manifest step must fail.
    const zip = resolve(sandbox, 'markdown-viewer-chrome.zip')
    await writeFile(zip, 'stale archive from a previous run')
    expect(existsSync(zip)).toBe(true)

    const proc = Bun.spawn([process.execPath, 'run', 'build/build.ts', 'chrome'], {
      cwd: sandbox,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])

    // The build really failed because the manifest is missing (not for some other reason).
    expect(code).not.toBe(0)
    expect(stderr).toMatch(/manifest source/)
    // A failed build must not leave the previous round's archive at the root pretending to
    // be this round's output.
    expect(existsSync(zip)).toBe(false)
  } finally {
    await rm(sandbox, {recursive: true, force: true})
  }
})
