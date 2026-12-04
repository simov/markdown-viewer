import {beforeAll, expect, test} from 'bun:test'
import {existsSync, readFileSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import vm from 'node:vm'
import {buildContent} from '../../build/steps/content'
import {buildVendor} from '../../build/steps/vendor'
import {paths} from '../../build/lib/paths'

const contentDir = resolve(paths.dist, 'chrome', 'content')
const vendorDir = resolve(paths.dist, 'chrome', 'vendor')

beforeAll(async () => {
  // main.js's liveness assertion uses a compiler bundle as its preload — build vendor first
  // when it is missing.
  if (!existsSync(resolve(vendorDir, 'compiler-markdown-it.js'))) {
    await buildVendor('chrome')
  }
  // Clear it first: leftovers from the previous round must not pass for this round's output.
  await rm(contentDir, {recursive: true, force: true})
  await buildContent('chrome')
})

/** Evaluate the artifacts in a sandbox and return that sandbox's global. */
function evaluate(...files: string[]): Record<string, unknown> {
  const context: Record<string, unknown> = {console: {log() {}, warn() {}, error() {}}}
  vm.createContext(context)
  vm.runInContext('globalThis.window = globalThis', context)
  for (const file of files) {
    vm.runInContext(readFileSync(file, 'utf8'), context, {filename: file})
  }
  return context
}

test('main.js is an IIFE artifact', () => {
  const code = readFileSync(resolve(contentDir, 'main.js'), 'utf8')
  expect(code.startsWith('(()=>')).toBe(true)
})

test('evaluating main.js builds the namespace: compilers / features / render / update are all there', () => {
  const context = evaluate(
    resolve(vendorDir, 'compiler-markdown-it.js'),
    resolve(contentDir, 'main.js')
  )
  const mdv = context.mdv as Record<string, unknown>
  expect(mdv).toBeDefined()
  expect(mdv.compilers).toBeDefined()
  expect(mdv.features).toBeDefined()
  expect(typeof mdv.render).toBe('function')
  expect(typeof mdv.update).toBe('function')
  // The compilers registered by the compiler bundle must **not** be wiped out by main.js
  const compilers = mdv.compilers as Record<string, unknown>
  expect(compilers['markdown-it']).toBeDefined()
})

test('evaluating mathjax.js leaves MathJax pre-configured and without a version (library not loaded yet)', () => {
  const context = evaluate(resolve(contentDir, 'mathjax.js'))
  const mathjax = context.MathJax as Record<string, unknown>
  expect(mathjax).toBeDefined()
  expect(mathjax.version).toBeUndefined()
  expect((mathjax.chtml as Record<string, unknown>).fontURL).toBeDefined()
})

test('the mathjax code is not in main.js (the configuration must apply before the library loads)', () => {
  const main = readFileSync(resolve(contentDir, 'main.js'), 'utf8')
  expect(main).not.toContain('inlineMath')
  expect(main).not.toContain('typesetPromise')
})

test('index.css and anchor.svg are copied into the artifact', () => {
  expect(existsSync(resolve(contentDir, 'index.css'))).toBe(true)
  expect(existsSync(resolve(contentDir, 'anchor.svg'))).toBe(true)
})
