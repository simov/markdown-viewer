/**
 * Missing / outdated type declarations for the compiler plugins.
 *
 * These packages either ship no types at all, or ship types written against an older
 * dependency and no longer match the current tree. Nothing is wrong at runtime (a plugin
 * is just a function), so only the types are filled in here.
 */

/* ------------------------------------------------------------------ *
 * markdown-it plugins: no `types` field in package.json
 * ------------------------------------------------------------------ */

declare module 'markdown-it-abbr' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-cjk-breaks' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-deflist' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-footnote' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-ins' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-mark' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-sub' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-sup' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

declare module 'markdown-it-task-lists' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

/**
 * markdown-it-attrs ships an `index.d.ts` written against markdown-it 13's types
 * (`import MarkdownIt = require('markdown-it')` + `md: MarkdownIt`), which under
 * markdown-it 15's types fails with TS2709 "Cannot use namespace as a type". It is
 * re-declared here in markdown-it 15's shape (this declaration wins over the package's
 * own `types` field).
 */
declare module 'markdown-it-attrs' {
  import type {MarkdownIt} from 'markdown-it'
  const plugin: (md: MarkdownIt, options?: Record<string, unknown>) => void
  export default plugin
}

/* ------------------------------------------------------------------ *
 * remark plugins
 * ------------------------------------------------------------------ */

/**
 * The types of remark-slug@7.0.1 are written against unified@10 (it carries its own
 * nested unified@10 and vfile@4), which does not match the unified@11 / vfile@5 that
 * remark@15 uses — the same tree ends up described by two incompatible VFile types.
 *
 * Nothing is wrong at runtime (the plugin is an ordinary function returning a transform),
 * so it is re-declared here in unified@11's shape.
 */
declare module 'remark-slug' {
  const plugin: () => (tree: unknown, file: unknown, next: unknown) => void
  export default plugin
}
