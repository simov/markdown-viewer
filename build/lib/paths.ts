import {existsSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'

/**
 * The key paths inside the repository. All of them are derived from `import.meta.dir`, so
 * the build points at the same repository no matter which working directory it is invoked
 * from.
 */

export const root = resolve(import.meta.dir, '..', '..')
export const dist = resolve(root, 'dist')
export const src = resolve(root, 'src')

/**
 * Locate the `node_modules` directory.
 *
 * Searched upwards from the repository root, the same way Node/Bun resolve modules: the
 * build script may be copied into a sandbox to run (see `tests/build/cleanup.test.ts`),
 * and the sandbox has no `node_modules` of its own — but its parent directory does.
 *
 * A getter rather than a value computed at module load: the sandbox's repository root
 * differs from the real one, and `paths.root` is a constant so the upward search gives the
 * same answer either way — but the getter makes "not found" happen **when it is used**
 * rather than at import time.
 */
function findNodeModules(): string {
  let dir = root
  for (;;) {
    const candidate = join(dir, 'node_modules')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`node_modules directory not found (searched upwards from ${root})`)
}

export const paths = {
  root,
  dist,
  src,
  get nodeModules(): string {
    return findNodeModules()
  },
}
