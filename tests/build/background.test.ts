import {beforeAll, expect, test} from 'bun:test'
import {existsSync} from 'node:fs'
import {readFile, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import vm from 'node:vm'
import {buildBackground, backgroundStubs} from '../../build/steps/background'
import {paths} from '../../build/lib/paths'

const backgroundDir = resolve(paths.dist, 'chrome', 'background')
const outFile = join(backgroundDir, 'index.js')

beforeAll(async () => {
  await rm(backgroundDir, {recursive: true, force: true})
  await buildBackground('chrome')
})

test('produces a single background/index.js', () => {
  expect(existsSync(outFile)).toBe(true)
  expect(existsSync(join(backgroundDir, 'index.js'))).toBe(true)
})

test('the artifact contains no importScripts(', async () => {
  // importScripts() does not exist at all in a Firefox background page — the old
  // implementation used it to load modules, so the Firefox background threw on startup
  // (upstream #304 / #321).
  const code = await readFile(outFile, 'utf8')
  expect(code).not.toContain('importScripts(')
})

test('the artifact is alive: evaluating it really registers the listeners', async () => {
  // "The file exists" cannot catch a dead bundle — such an artifact loads, reports nothing,
  // and does nothing. Registering the listeners synchronously is what lets the service
  // worker be woken up.
  const code = await readFile(outFile, 'utf8')
  const context: Record<string, unknown> = {...backgroundStubs()}
  vm.createContext(context)
  vm.runInContext('globalThis.window = globalThis', context)
  vm.runInContext(code, context)

  const listeners = (context.chrome as {__listeners: {tabs: number, messages: number}}).__listeners
  expect(listeners.tabs).toBe(1)
  expect(listeners.messages).toBe(1)
})

test('the artifact carries the Prism dependency-map loading logic', async () => {
  // R9: the background injects non-core languages on demand, driven by the build-generated
  // prism-deps.json.
  const code = await readFile(outFile, 'utf8')
  expect(code).toContain('prism-deps.json')
})

test('the artifact contains no dynamic import()', async () => {
  // Chrome's service worker does not support dynamic import() (the docs say so outright).
  const code = await readFile(outFile, 'utf8')
  expect(code).not.toMatch(/\bimport\s*\(/)
})

test('the artifact is ESM, not CommonJS', async () => {
  // Firefox's background page loads this file with type: "module" — CommonJS require() does
  // not exist there.
  const code = await readFile(outFile, 'utf8')
  expect(code).not.toMatch(/\brequire\s*\(/)
  expect(code).not.toContain('module.exports')
})
