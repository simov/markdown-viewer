import {expect, test} from 'bun:test'
import {
  captureDiagramSources,
  createMermaidRenderer,
  readDiagramSource,
  readDiagramSourceState,
  resolveMermaidTheme,
} from '../../src/content/features/mermaid'

/**
 * A minimal element stand-in: there is no DOM environment in this project (no jsdom), so only
 * the getAttribute, setAttribute, textContent and querySelector that capture / read use are
 * implemented.
 *
 * `hasSvg` simulates "the node already holds rendered SVG" (which is what mermaid leaves
 * behind).
 */
const fakeNode = (text: string, attributes: Record<string, string> = {}, hasSvg = false) => {
  const attrs = {...attributes}
  return {
    textContent: text,
    getAttribute: (name: string) => attrs[name] ?? null,
    setAttribute: (name: string, value: string) => {
      attrs[name] = value
    },
    removeAttribute: (name: string) => {
      delete attrs[name]
    },
    querySelector: (selector: string) =>
      hasSvg && selector === 'svg' ? ({tagName: 'svg'} as unknown as Element) : null,
  } as unknown as HTMLElement
}

test('a dark theme maps to dark', () => {
  expect(resolveMermaidTheme('dark', false)).toBe('dark')
})

test('a light theme maps to default', () => {
  expect(resolveMermaidTheme('light', false)).toBe('default')
})

test('an auto theme follows the system preference', () => {
  expect(resolveMermaidTheme('auto', true)).toBe('dark')
  expect(resolveMermaidTheme('auto', false)).toBe('default')
})

test('the diagram source is stored in data-source', () => {
  const node = fakeNode('graph TD; A-->B')
  captureDiagramSources([node])
  expect(node.getAttribute('data-source')).toBe('graph TD; A-->B')
})

test('an existing data-source is not overwritten (the source must not become the SVG on redraw)', () => {
  const node = fakeNode('<svg></svg>', {'data-source': 'graph TD; A-->B'})
  captureDiagramSources([node])
  expect(node.getAttribute('data-source')).toBe('graph TD; A-->B')
})

test('readDiagramSource prefers data-source', () => {
  const node = fakeNode('<svg></svg>', {'data-source': 'graph TD; A-->B'})
  expect(readDiagramSource(node)).toBe('graph TD; A-->B')
})

test('readDiagramSource falls back to the node text without data-source', () => {
  expect(readDiagramSource(fakeNode('graph TD; A-->B'))).toBe('graph TD; A-->B')
})

test('readDiagramSourceState tells "never captured" from "captured empty"', () => {
  expect(readDiagramSourceState(fakeNode('graph TD; A-->B'))).toEqual({
    captured: false,
    text: 'graph TD; A-->B',
  })
  expect(readDiagramSourceState(fakeNode('', {'data-source': ''}))).toEqual({
    captured: true,
    text: '',
  })
  expect(readDiagramSourceState(fakeNode('x', {'data-source': 'graph TD; A-->B'}))).toEqual({
    captured: true,
    text: 'graph TD; A-->B',
  })
})

test('captureDiagramSources does not store rendered SVG text as the source', () => {
  // The node already holds rendered SVG and has no data-source: the source is gone and the
  // current text is the SVG's text (garbage). Storing it would poison every later redraw.
  const node = fakeNode('A-->B', {}, true)
  captureDiagramSources([node])
  expect(node.getAttribute('data-source')).toBeNull()
})

/* ------------------------------------------------------------------ *
 * panzoom wiring
 *
 * After rendering, mermaid puts the SVG back into the node and postRenderCallback receives the
 * SVG's id. Zoom / pan go through panzoom — its canvas mode needs `element.parentNode`, so the
 * "the SVG has no parent element" check **must** come before `new Panzoom(...)`: after it, the
 * constructor would be the failure point, that warning would never fire, and a Panzoom
 * instance would already have been created and then discarded.
 * ------------------------------------------------------------------ */

const scope = globalThis as unknown as {
  mermaid?: unknown
  Panzoom?: unknown
  document?: unknown
}

/**
 * Install a mermaid / panzoom / document stub.
 *
 * `failFor` makes **a specific diagram** fail to render — used to verify "one bad diagram does
 * not affect the others".
 */
function stubPanzoom(
  parent: unknown,
  opts: {failFor?: (node: unknown) => boolean} = {},
): {
  constructed: () => number
  warnings: string[]
  errors: string[]
  restore: () => void
} {
  const saved = {
    mermaid: scope.mermaid,
    Panzoom: scope.Panzoom,
    document: scope.document,
    warn: console.warn,
    error: console.error,
  }
  const warnings: string[] = []
  const errors: string[] = []
  let constructed = 0
  scope.mermaid = {
    initialize: () => {},
    run: async (options: {nodes?: unknown[]; postRenderCallback?: (id: string) => void}) => {
      if (opts.failFor?.(options.nodes?.[0])) {
        throw new Error('this diagram cannot be drawn')
      }
      options.postRenderCallback?.('svg-1')
    },
  }
  scope.Panzoom = function PanzoomStub() {
    constructed++
    return {zoomWithWheel: () => {}}
  }
  scope.document = {
    getElementById: () => ({parentElement: parent}),
  }
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((arg) => String(arg)).join(' '))
  }
  console.error = (...args: unknown[]) => {
    errors.push(args.map((arg) => String(arg)).join(' '))
  }
  return {
    constructed: () => constructed,
    warnings,
    errors,
    restore: () => {
      scope.mermaid = saved.mermaid
      scope.Panzoom = saved.Panzoom
      scope.document = saved.document
      console.warn = saved.warn
      console.error = saved.error
    },
  }
}

test('no Panzoom is created when the SVG has no parent element (the guard must precede the constructor)', async () => {
  const stub = stubPanzoom(null)
  try {
    await createMermaidRenderer().render([fakeNode('graph TD; A-->B')], 'light')
    expect(stub.constructed()).toBe(0)
    // Zoom not being attached has to be said out loud — no silent degradation
    expect(stub.warnings.some((line) => line.includes('no parent element'))).toBe(true)
  } finally {
    stub.restore()
  }
})

test('Panzoom is created and wheel zoom attached when the SVG has a parent element', async () => {
  const listeners: Array<(event: {shiftKey: boolean}) => void> = []
  const container = {
    addEventListener: (type: string, listener: (event: {shiftKey: boolean}) => void) => {
      if (type === 'wheel') listeners.push(listener)
    },
  }
  const stub = stubPanzoom(container)
  try {
    await createMermaidRenderer().render([fakeNode('graph TD; A-->B')], 'light')
    expect(stub.constructed()).toBe(1)
    expect(listeners).toHaveLength(1)
  } finally {
    stub.restore()
  }
})

/* ------------------------------------------------------------------ *
 * Per-diagram isolation
 *
 * One diagram failing to render **must not** keep the others from rendering (the old
 * implementation ran all diagrams in one run(), and on failure there was only a blanket
 * "initialisation failed" — neither which diagram nor whether the others rendered).
 * ------------------------------------------------------------------ */

test('one failing diagram does not affect the others, and the failure names the diagram', async () => {
  const bad = fakeNode('graph TD; bad diagram')
  const good = fakeNode('sequenceDiagram; good diagram')
  const stub = stubPanzoom({addEventListener: () => {}}, {failFor: (node) => node === bad})
  try {
    await createMermaidRenderer().render([bad, good], 'light')
    // The good one still rendered (Panzoom was attached)
    expect(stub.constructed()).toBe(1)
    // The failure has to be reported, naming which diagram
    expect(stub.errors.some((line) => line.includes('diagram 1 failed to render'))).toBe(true)
    expect(stub.errors.some((line) => line.includes('1 diagram(s) failed to render'))).toBe(true)
  } finally {
    stub.restore()
  }
})

test('a full success reports success too (how many diagrams rendered)', async () => {
  const stub = stubPanzoom({addEventListener: () => {}})
  try {
    await createMermaidRenderer().render([fakeNode('a'), fakeNode('b')], 'light')
    expect(stub.errors.join('\n')).not.toContain('failed to render')
  } finally {
    stub.restore()
  }
})
