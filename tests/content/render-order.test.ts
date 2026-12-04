import {afterEach, expect, test} from 'bun:test'
import {ensureNamespace} from '../../src/content/namespace'
import type {MdvState} from '../../src/content/namespace'
import '../../src/content/main'

/**
 * The ordering test for "the redraw must finish before the features run".
 *
 * mithril's `redraw()` is **rAF-scheduled** and returns `undefined` — `await render()` only
 * waits one microtask, so the rAF callback (a macrotask) never ran. The features then act on
 * the **old DOM**, and the next frame replaces the contents of `#_html` with the new HTML →
 * the freshly rendered mermaid SVG / typeset formulas / highlighting are all wiped out.
 *
 * No DOM is used here (the project forbids a DOM test dependency): a **fake mithril** that
 * records the order of "redraw" and "feature" is enough — with the right order, the DOM is
 * updated before the features run.
 */

const scope = globalThis as unknown as {
  m?: unknown
  document?: unknown
  requestAnimationFrame?: unknown
}

const saved = {
  m: scope.m,
  document: scope.document,
  requestAnimationFrame: scope.requestAnimationFrame,
}

afterEach(() => {
  scope.m = saved.m
  scope.document = saved.document
  scope.requestAnimationFrame = saved.requestAnimationFrame
})

const state = (): MdvState =>
  ({
    theme: 'github',
    raw: false,
    themes: {width: 'auto'},
    content: {autoreload: false, emoji: false, mathjax: false, mermaid: false, syntax: true, toc: false},
    compiler: 'markdown-it',
    custom: {theme: '', color: 'auto'},
    icon: 'default',
    markdown: '# x',
    html: '<h1 id="x">x</h1>',
    toc: '',
  }) as MdvState

/** Install a fake mithril plus a fake document and return the recorded call order. */
function stub(order: string[], withSync: boolean): void {
  scope.m = {
    mount: () => {},
    redraw: withSync
      ? Object.assign(
          () => {
            order.push('redraw(async)')
          },
          {
            sync: () => {
              order.push('redraw.sync')
            },
          }
        )
      : () => {
          order.push('redraw(async)')
        },
    trust: (html: string) => html,
  }
  scope.document = {
    body: {
      classList: {
        add() {},
        remove() {},
        toggle() {},
      },
    },
  }
}

/** Run mdv.render() once and return the call order. */
async function renderOnce(withSync: boolean): Promise<string[]> {
  const order: string[] = []
  stub(order, withSync)
  const mdv = ensureNamespace()
  const savedFeatures = mdv.features
  mdv.features = {
    prism: {
      init: () => {
        order.push('feature')
      },
    },
  }
  mdv.state = state()
  try {
    await mdv.render()
  } finally {
    mdv.features = savedFeatures
  }
  return order
}

test('the redraw goes through redraw.sync: the features act on the updated DOM', async () => {
  expect(await renderOnce(true)).toEqual(['redraw.sync', 'feature'])
})

test('without redraw.sync it waits a frame instead of falling back to a bare redraw', async () => {
  const order: string[] = []
  scope.requestAnimationFrame = (callback: () => void) => {
    order.push('raf')
    callback()
    return 1
  }
  stub(order, false)

  const mdv = ensureNamespace()
  const savedFeatures = mdv.features
  mdv.features = {
    prism: {
      init: () => {
        order.push('feature')
      },
    },
  }
  mdv.state = state()
  try {
    await mdv.render()
  } finally {
    mdv.features = savedFeatures
  }

  // After a bare redraw it must **wait a frame** — the features must not jump ahead of the
  // redraw.
  expect(order).toEqual(['redraw(async)', 'raf', 'feature'])
})
