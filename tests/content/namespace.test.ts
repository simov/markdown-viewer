import {afterEach, beforeEach, expect, test} from 'bun:test'
import {ensureNamespace, registerFeature, resolveColor, themeColor} from '../../src/content/namespace'
import type {MdvNamespace, MdvState} from '../../src/content/namespace'

const scope = globalThis as unknown as {mdv?: unknown}

/**
 * Remove `globalThis.mdv` before each case and put it back afterwards.
 *
 * It has to be put back rather than deleted: the compiler modules (markdown-it / marked /
 * remark) register themselves on `globalThis.mdv.compilers` **when they are imported**.
 * Modules are evaluated once, so deleting the namespace loses that registration — importing
 * the same module again in another case will not redo it.
 */
let saved: unknown

beforeEach(() => {
  saved = scope.mdv
  scope.mdv = undefined
})

afterEach(() => {
  scope.mdv = saved
})

const state = (overrides: Partial<MdvState> = {}): MdvState =>
  ({
    theme: 'github',
    raw: false,
    themes: {width: 'auto'},
    content: {autoreload: false, emoji: false, mathjax: false, mermaid: false, syntax: true, toc: false},
    compiler: 'markdown-it',
    custom: {theme: '', color: 'auto'},
    icon: 'default',
    markdown: '',
    html: '',
    toc: '',
    ...overrides,
  }) as MdvState

test('the first call creates the namespace', () => {
  const mdv = ensureNamespace()
  expect(mdv.compilers).toBeDefined()
  expect(mdv.features).toBeDefined()
  expect(mdv.state).toBeNull()
  expect(typeof mdv.render).toBe('function')
  expect(typeof mdv.update).toBe('function')
})

test('repeated calls return the same object', () => {
  expect(ensureNamespace()).toBe(ensureNamespace())
})

test('an existing namespace is not overwritten', () => {
  scope.mdv = {compilers: {x: 1}, features: {}, state: null, render() {}, update() {}}
  const mdv = ensureNamespace()
  expect((mdv.compilers as Record<string, unknown>).x).toBe(1)
})

test('a missing compilers / features is filled in (R6)', () => {
  // The compiler bundles use an inline `globalThis.mdv ??= {compilers: {}, features: {}}`,
  // so once any path creates a namespace without `features`, a later
  // `mdv.features.x = …` throws a TypeError.
  scope.mdv = {compilers: {}}
  const mdv = ensureNamespace()
  expect(mdv.compilers).toBeDefined()
  expect(mdv.features).toBeDefined()
  expect(typeof mdv.render).toBe('function')
  expect(typeof mdv.update).toBe('function')
})

test('both keys are present when the whole namespace is missing', () => {
  scope.mdv = undefined
  const mdv = ensureNamespace()
  expect(Object.hasOwn(mdv, 'compilers')).toBe(true)
  expect(Object.hasOwn(mdv, 'features')).toBe(true)
})

test('registerFeature attaches a feature to the namespace', () => {
  const mdv = ensureNamespace()
  const feature = {init: () => {}}
  registerFeature('demo', feature)
  expect(mdv.features.demo).toBe(feature)
})

test('an existing state in the namespace is not wiped out', () => {
  const mdv = ensureNamespace()
  const current = state({markdown: '# hi'})
  mdv.state = current
  expect(ensureNamespace().state).toBe(current)
})

/* ------------------------------------------------------------------ *
 * Theme light/dark
 * ------------------------------------------------------------------ */

test('themeColor reads the theme light/dark from theme-specs', () => {
  expect(themeColor(state({theme: 'github'}))).toBe('light')
  expect(themeColor(state({theme: 'github-dark'}))).toBe('dark')
  expect(themeColor(state({theme: 'bamboo'}))).toBe('auto')
})

test('themeColor takes the custom colours for the custom theme', () => {
  expect(themeColor(state({theme: 'custom', custom: {theme: '', color: 'dark'}}))).toBe('dark')
  expect(themeColor(state({theme: 'custom', custom: {theme: '', color: 'auto'}}))).toBe('auto')
})

test('resolveColor expands auto (no matchMedia under Bun, so it counts as light)', () => {
  expect(resolveColor(state({theme: 'github'}))).toBe('light')
  expect(resolveColor(state({theme: 'github-dark'}))).toBe('dark')
  expect(resolveColor(state({theme: 'bamboo'}))).toBe('light')
  // Passing dark explicitly expands auto to dark
  expect(resolveColor(state({theme: 'bamboo'}), true)).toBe('dark')
})

test('ensureNamespace returns an MdvNamespace', () => {
  const mdv: MdvNamespace = ensureNamespace()
  expect(mdv).toBeDefined()
})
