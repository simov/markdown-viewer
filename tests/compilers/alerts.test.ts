import {expect, test} from 'bun:test'
import {remark} from 'remark'
import remarkHtml from 'remark-html'
import remarkAlerts from 'remark-alerts'
import {compilerSpecs} from '../../src/shared/compiler-specs'
import {ALERT_ICONS} from '../../src/shared/alerts'
import {createMarkdownItCompiler} from '../../src/content/compilers/markdown-it'
import {createMarkedCompiler} from '../../src/content/compilers/marked'
import {createRemarkCompiler} from '../../src/content/compilers/remark'
import type {Compiler} from '../../src/types/compiler'

/** The three compilers share one creator signature. */
const creators: Record<string, (options: Record<string, unknown>) => Compiler> = {
  'markdown-it': createMarkdownItCompiler,
  marked: createMarkedCompiler,
  remark: createRemarkCompiler,
}

const names = Object.keys(creators)

function compile(
  name: string,
  markdown: string,
  overrides: Record<string, unknown> = {}
): string {
  const defaults = compilerSpecs[name].defaults
  return creators[name]({...defaults, ...overrides}).compile(markdown)
}

/** The whole alert block (container + title + body) — the three compilers must agree. */
function alertMarkup(html: string): string {
  const lines = html.split('\n')
  const start = lines.findIndex((line) => line.includes('markdown-alert markdown-alert-'))
  if (start < 0) return ''
  const end = lines.findIndex((line, index) => index > start && line.includes('</div>'))
  if (end < 0) return ''
  return lines.slice(start, end + 1).join('\n')
}

for (const name of names) {
  test(`${name} renders NOTE`, () => {
    const html = compile(name, '> [!NOTE]\n> Useful information.')
    expect(html).toContain('markdown-alert')
    expect(html).toContain('markdown-alert-note')
  })

  test(`${name} renders WARNING`, () => {
    const html = compile(name, '> [!WARNING]\n> Careful.')
    expect(html).toContain('markdown-alert-warning')
  })

  test(`${name} renders all five kinds`, () => {
    for (const kind of ['note', 'tip', 'important', 'warning', 'caution']) {
      const html = compile(name, `> [!${kind.toUpperCase()}]\n> text`)
      expect(html).toContain(`markdown-alert-${kind}`)
    }
  })

  test(`${name} gives the alert title the markdown-alert-title class`, () => {
    const html = compile(name, '> [!NOTE]\n> Useful information.')
    expect(html).toContain('markdown-alert-title')
  })

  test(`${name} produces no alert markup when alerts is off`, () => {
    const html = compile(name, '> [!NOTE]\n> Useful information.', {alerts: false})
    expect(html).not.toContain('markdown-alert')
    expect(html).toContain('[!NOTE]')
  })

  test(`${name} keeps a blockquote that is not an alert as a blockquote`, () => {
    const html = compile(name, '> just a quote')
    expect(html).toContain('<blockquote>')
    expect(html).not.toContain('markdown-alert')
  })

  test(`${name} keeps the alert body inside the container`, () => {
    const html = compile(name, '> [!NOTE]\n> Useful information.')
    expect(html).toContain('Useful information.')
  })
}

test('the three compilers produce identical alert markup', () => {
  // What is compared is the **whole alert block** (container + title + body) — comparing only
  // the container line and the title line would let differences in the body slip through.
  const markdown = '> [!NOTE]\n> Useful information.'
  const markups = names.map((name) => alertMarkup(compile(name, markdown)))
  for (const markup of markups) {
    expect(markup).not.toBe('')
  }
  expect(markups[1]).toBe(markups[0])
  expect(markups[2]).toBe(markups[0])
})

test('the alerts default is on', () => {
  for (const name of names) {
    expect(compilerSpecs[name].defaults.alerts).toBe(true)
  }
})

test('with sanitize on, remark strips the alert class (the established semantics of sanitize)', () => {
  // remark-html's sanitizer strips className (and raw HTML, so the icon goes too), which turns
  // the alert into an unstyled box.
  //
  // **That is the established consequence of the user turning sanitize on**, not a bug:
  // sanitize already strips the language-* of code blocks and the anchor class. Redefining
  // sanitize for the sake of alerts would break configurations users already have (a global
  // constraint).
  //
  // This test pins that fork down — it will not drift silently later.
  const html = compile('remark', '> [!NOTE]\n> Useful information.', {sanitize: true})
  expect(html).not.toContain('markdown-alert')
  expect(html).not.toContain('markdown-alert-title')
  // The container is still there, just without class names
  expect(html).toContain('<div>')
})

test('markdown-it / marked have no sanitize switch, so alerts are unaffected', () => {
  // They do not have that option at all — only remark does, so the other two compilers still
  // produce styled alerts.
  for (const name of ['markdown-it', 'marked']) {
    const html = compile(name, '> [!NOTE]\n> Useful information.', {sanitize: true})
    expect(html).toContain('markdown-alert markdown-alert-note')
    expect(html).toContain('markdown-alert-title')
  }
})

test('the icons are identical to the remark-alerts defaults', () => {
  // The remark side passes the icons explicitly via ALERT_ICONS (it does not rely on the
  // library defaults staying put). That set was copied verbatim from remark-alerts' defaults —
  // if the copy is wrong all three compilers still agree (they all use this one set), but the
  // user no longer sees GitHub's icons.
  //
  // **All five have to be rendered**: only the first paragraph of a blockquote becomes an
  // alert, so testing NOTE alone would leave the other four icons out of the DOM and a bad
  // copy would go unnoticed.
  const markdown = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
    .map((kind) => `> [!${kind}]\n> x\n`)
    .join('\n')
  const render = (icons?: Record<string, string>): string =>
    remark()
      .use(remarkAlerts, icons ? {icons} : {})
      .use(remarkHtml, {sanitize: false})
      .processSync(markdown)
      .toString()
  const rendered = render()
  // All five icons are in there (a missing one means some kind's icon was not rendered, so a
  // difference could not be detected)
  const octicons = {
    note: 'octicon-info',
    tip: 'octicon-light-bulb',
    important: 'octicon-report',
    warning: 'octicon-alert',
    caution: 'octicon-stop',
  }
  for (const className of Object.values(octicons)) {
    expect(rendered).toContain(className)
  }
  expect(render(ALERT_ICONS)).toBe(rendered)
})
